'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const notifications = require('../notifications');

test('notification types: five categories with user-facing metadata', () => {
  assert.deepEqual(notifications.TYPES, ['trade', 'price_alert', 'news', 'announcement', 'calendar']);
  for (const type of notifications.TYPES) {
    const meta = notifications.TYPE_META.find((m) => m.key === type);
    assert.ok(meta && meta.label && meta.description && meta.icon, `missing meta for ${type}`);
  }
});

test('normalizePrefs: everything defaults on, explicit false is respected, junk ignored', () => {
  assert.deepEqual(notifications.normalizePrefs(undefined), notifications.defaultPrefs());
  assert.deepEqual(notifications.normalizePrefs({}), notifications.defaultPrefs());
  const prefs = notifications.normalizePrefs({ announcement: false, news: false, trade: 'nope', bogus: false });
  assert.equal(prefs.announcement, false);
  assert.equal(prefs.news, false);
  assert.equal(prefs.trade, true, 'non-boolean is not treated as off');
  assert.equal(prefs.price_alert, true);
  assert.equal(prefs.calendar, true);
  assert.equal('bogus' in prefs, false, 'unknown preference keys are dropped');
});

test('sanitizeLink: only internal single-slash paths are kept', () => {
  assert.equal(notifications.sanitizeLink('/pricing'), '/pricing');
  assert.equal(notifications.sanitizeLink('  /terminal?symbol=BTCUSDT  '), '/terminal?symbol=BTCUSDT');
  assert.equal(notifications.sanitizeLink(''), '');
  assert.equal(notifications.sanitizeLink(null), '');
  assert.equal(notifications.sanitizeLink('//evil.example/phish'), '', 'protocol-relative URLs rejected');
  assert.equal(notifications.sanitizeLink('https://evil.example'), '', 'absolute URLs rejected');
  assert.equal(notifications.sanitizeLink('javascript:alert(1)'), '', 'javascript URIs rejected');
  assert.equal(notifications.sanitizeLink(`/${'a'.repeat(500)}`).length, 400, 'links are capped at 400 chars');
});

test('displaySymbol formats crypto and forex symbols for titles', () => {
  assert.equal(notifications.displaySymbol('BTCUSDT'), 'BTC/USDT');
  assert.equal(notifications.displaySymbol('ethusdt'), 'ETH/USDT');
  assert.equal(notifications.displaySymbol('EUR_USD'), 'EUR/USD');
  assert.equal(notifications.displaySymbol('XAU_USD'), 'XAU/USD');
  assert.equal(notifications.displaySymbol(''), '');
});
