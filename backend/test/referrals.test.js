'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const referrals = require('../referrals');

test('referral programme terms: 20% off first purchase, 1 month free per paid referral, max 12 a year', () => {
  assert.equal(referrals.DISCOUNT_PCT, 20);
  assert.equal(referrals.REWARD_MONTHS, 1);
  assert.equal(referrals.REWARD_TITLE, '1 month free paid plan');
  assert.equal(referrals.MAX_REFERRALS_PER_YEAR, 12);
});

test('annual cap: calendar year counted in PKT (UTC+5) and resets at 1 Jan 00:00 PKT', () => {
  assert.equal(referrals.referralYear(new Date('2026-12-31T18:59:59.999Z')), 2026); // 23:59:59 PKT, 31 Dec
  assert.equal(referrals.referralYear(new Date('2026-12-31T19:00:00.000Z')), 2027); // 00:00 PKT, 1 Jan
  const b = referrals.yearBounds(2026);
  assert.equal(b.start.toISOString(), '2025-12-31T19:00:00.000Z');
  assert.equal(b.end.toISOString(), '2026-12-31T19:00:00.000Z');
  assert.equal(b.end.getTime() - b.start.getTime(), 365 * 24 * 3600 * 1000);
});

test('normalizeCode: trims, uppercases and strips spaces / punctuation', () => {
  assert.equal(referrals.normalizeCode('  k7m2-qx4p '), 'K7M2QX4P');
  assert.equal(referrals.normalizeCode('abc def'), 'ABCDEF');
  assert.equal(referrals.normalizeCode(null), '');
  assert.equal(referrals.normalizeCode(undefined), '');
});

test('generateCode: 8 readable chars, no ambiguous 0/O/1/I, always passes CODE_RE', () => {
  const seen = new Set();
  for (let i = 0; i < 200; i++) {
    const code = referrals.generateCode();
    assert.match(code, referrals.CODE_RE);
    assert.equal(code.length, 8);
    assert.ok(!/[0O1I]/.test(code), `ambiguous char in ${code}`);
    seen.add(code);
  }
  assert.ok(seen.size > 190, 'codes are effectively unique');
});

test('CODE_RE: accepts 8 alphanumerics only', () => {
  assert.equal(referrals.CODE_RE.test('K7M2QX4P'), true);
  assert.equal(referrals.CODE_RE.test('k7m2qx4p'), false, 'codes are uppercase');
  assert.equal(referrals.CODE_RE.test('ABC'), false);
  assert.equal(referrals.CODE_RE.test('K7M2-QX4'), false);
});

test('linkPath builds the /register?ref= link', () => {
  assert.equal(referrals.linkPath('k7m2qx4p'), '/register?ref=K7M2QX4P');
  assert.equal(referrals.linkPath('K7M2QX4P'), '/register?ref=K7M2QX4P');
});

test('publicName: first name + last initial, never the full last name', () => {
  assert.equal(referrals.publicName({ firstName: 'Saad', lastName: 'Baig' }), 'Saad B.');
  assert.equal(referrals.publicName({ firstName: 'saad', lastName: '' }), 'saad');
  assert.equal(referrals.publicName({ firstName: '', lastName: 'Baig' }), 'A Scanr user');
  assert.equal(referrals.publicName(null), 'A Scanr user');
  assert.ok(!referrals.publicName({ firstName: 'Saad', lastName: 'Baig' }).includes('Baig'));
});

test('maskEmail hides the local part and keeps the domain', () => {
  assert.equal(referrals.maskEmail('friend@example.com'), 'f*****@example.com');
  assert.equal(referrals.maskEmail('ab@x.io'), 'a**@x.io');
  assert.equal(referrals.maskEmail('not-an-email'), '');
  assert.equal(referrals.maskEmail(''), '');
});

test('validateCode / trackClick reject malformed codes without touching the database', async () => {
  assert.deepEqual(await referrals.validateCode('abc'), { valid: false, reason: 'invalid_code', code: 'ABC' });
  assert.deepEqual(await referrals.validateCode(''), { valid: false, reason: 'invalid_code', code: '' });
  assert.deepEqual(await referrals.trackClick('nope'), { tracked: false });
});

test('recordPurchase validates plan + amount before any query', async () => {
  const noPlan = await referrals.recordPurchase({ userId: '507f1f77bcf86cd799439011', plan: '', amount: 49 });
  assert.equal(noPlan.ok, false);
  assert.match(noPlan.error, /plan/i);

  const longPlan = await referrals.recordPurchase({ userId: '507f1f77bcf86cd799439011', plan: 'x'.repeat(41), amount: 49 });
  assert.equal(longPlan.ok, false);
  assert.match(longPlan.error, /plan/i);

  for (const amount of [0, -5, NaN, 'free']) {
    const bad = await referrals.recordPurchase({ userId: '507f1f77bcf86cd799439011', plan: 'lifetime', amount });
    assert.equal(bad.ok, false, `amount ${amount} should be rejected`);
    assert.match(bad.error, /amount/i);
  }
});

test('first-purchase discount math: 20% off the list price', () => {
  // Mirrors the rounding recordPurchase applies (round2).
  const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
  const original = 49;
  const pct = referrals.DISCOUNT_PCT;
  const discountAmount = round2(original * pct / 100);
  const charged = round2(original - discountAmount);
  assert.equal(discountAmount, 9.8);
  assert.equal(charged, 39.2);
  // "any plan" — the same percentage applies to any list price.
  const annual = 120;
  assert.equal(round2(annual - round2(annual * pct / 100)), 96);
});
