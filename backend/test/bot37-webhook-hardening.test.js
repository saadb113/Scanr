'use strict';
// BOT-37: TradingView webhook hardening — shared name normalization, maxAge
// clamp, received-timestamp requirement, close-signal entry guard, signal
// SL/TP honoured, hashed token storage, configured public URL, licence rules.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const strategyBot = require('../strategyBot');
const webhook = require('../tradingViewWebhook');

const now = Date.now();
const sig = (over = {}) => ({
    signal: 'mysignal', action: 'buy', symbol: 'BTCUSDT',
    receivedAt: new Date(now - 60_000), expiresAt: new Date(now + 9 * 60_000),
    consumedAt: null, ...over,
});

test('BOT-37: signal "My Signal!" matches block "my signal" (one normalization)', () => {
    assert.equal(webhook.__test.normalizeSignalName('My Signal!'), 'mysignal');
    const block = { type: 'TRADINGVIEW_SIGNAL', params: { signal: 'my signal', direction: 'buy', maxAge: 10 } };
    const found = strategyBot.__test.findExternalSignal(block, { externalSignals: [sig()] }, now);
    assert.ok(found);
    const block2 = { type: 'TRADINGVIEW_SIGNAL', params: { signal: 'My Signal!', direction: 'buy', maxAge: 10 } };
    assert.ok(strategyBot.__test.findExternalSignal(block2, { externalSignals: [sig({ signal: 'my signal' })] }, now));
});

test('BOT-37: oversized maxAge is clamped to the UI max (10m); missing receivedAt never matches', () => {
    const stale = sig({ receivedAt: new Date(now - 30 * 60_000), expiresAt: new Date(now + 60_000) });
    const block = { type: 'TRADINGVIEW_SIGNAL', params: { signal: '', direction: 'any', maxAge: 9999 } };
    assert.equal(strategyBot.__test.findExternalSignal(block, { externalSignals: [stale] }, now), null);
    const noStamp = sig({ receivedAt: null, createdAt: null });
    const block2 = { type: 'TRADINGVIEW_SIGNAL', params: { signal: '', direction: 'any', maxAge: 10 } };
    assert.equal(strategyBot.__test.findExternalSignal(block2, { externalSignals: [noStamp] }, now), null);
    // No expiry either: unknown freshness fails closed.
    const noExpiry = sig({ expiresAt: null });
    assert.equal(strategyBot.__test.findExternalSignal(block2, { externalSignals: [noExpiry] }, now), null);
});

test('BOT-37: close signal cannot open a position; buy/sell cannot satisfy exit intent', () => {
    assert.equal(strategyBot.__test.signalActionMatchesBranch('close', 'entry'), false);
    assert.equal(strategyBot.__test.signalActionMatchesBranch('buy', 'entry'), true);
    assert.equal(strategyBot.__test.signalActionMatchesBranch('sell', 'entry'), true);
    assert.equal(strategyBot.__test.signalActionMatchesBranch('close', 'exit'), true);
    assert.equal(strategyBot.__test.signalActionMatchesBranch('buy', 'exit'), false);
    const src = fs.readFileSync(path.join(__dirname, '..', 'strategyBot.js'), 'utf8');
    assert.match(src, /signalActionMatchesBranch\(ind\._pendingSignal\.action, 'entry'\)/);
});

test('BOT-37: signal SL/TP are honoured by ENTER_POSITION; wrong-side levels reject', () => {
    const actions = [{ type: 'ENTER_POSITION', params: { direction: 'long', sizeType: 'pct_capital', sizeValue: 2, stopMode: 'percent', slPct: 1, tpMode: 'pnl', tpPnl: 10 } }];
    const plan = strategyBot.__test.assertProtectionPlan({
        side: 'Buy', price: 100, atr: 1, actions, signal: { sl: 95, tp: 112 }, qty: 1, leverage: 1,
    });
    assert.equal(plan.sl, 95);
    assert.equal(plan.tp, 112);
    assert.throws(() => strategyBot.__test.assertProtectionPlan({
        side: 'Buy', price: 100, atr: 1, actions, signal: { sl: 105 }, qty: 1, leverage: 1,
    }), /wrong side|invalid/i);
});

test('BOT-37: token stored hashed, header accepted, URL from configured base, licence enforced', () => {
    assert.equal(typeof webhook.__test.hashToken, 'function');
    assert.notEqual(webhook.__test.hashToken('abc'), 'abc');
    assert.equal(webhook.__test.hashToken('abc'), webhook.__test.hashToken('abc'));
    const src = fs.readFileSync(path.join(__dirname, '..', 'tradingViewWebhook.js'), 'utf8');
    assert.match(src, /tokenHash/);
    assert.match(src, /x-scanr-webhook-token/);
    assert.match(src, /PUBLIC_BASE_URL/);
    assert.doesNotMatch(src, /x-forwarded-host/);
    assert.match(src, /licenseStatus !== 'active'/);
    const models = fs.readFileSync(path.join(__dirname, '..', 'models.js'), 'utf8');
    assert.match(models, /tokenHash/);
    // Atomic supersede: one unconsumed signal per user/name/symbol/action.
    assert.match(models, /external_one_unconsumed_signal/);
});
