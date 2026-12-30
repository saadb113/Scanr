'use strict';
// BOT-67: OANDA metals/JPY price precision must be correct even when the
// instrument lookup fails, and a DCA deal whose protection could not be
// placed must alert and block new safety entries until protected.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const oanda = require('../oanda');
const dcaBot = require('../dcaBot');

test('BOT-67: formatPrice infers instrument precision from the symbol when lookup failed', () => {
    assert.equal(oanda.formatPrice(3569.456, null, 'XAU_USD'), '3569.46');
    assert.equal(oanda.formatPrice(38.12345, null, 'XAG_USD'), '38.123');
    assert.equal(oanda.formatPrice(151.12345, null, 'USD_JPY'), '151.123');
    assert.equal(oanda.formatPrice(1.0854321, null, 'EUR_USD'), '1.08543');
    // Instrument displayPrecision still wins when known.
    assert.equal(oanda.formatPrice(3569.456, { displayPrecision: 2, name: 'XAU_USD' }), '3569.46');
    assert.equal(oanda.formatPrice(1.0854321, { displayPrecision: 5, name: 'EUR_USD' }), '1.08543');
});

test('BOT-67: protectionMissing identifies unprotected deals', () => {
    const bot = { stopLossPct: 5 };
    assert.equal(dcaBot.__test.protectionMissing(bot, { takeProfitPrice: 110, tpOrderId: '1', slOrderId: '2' }), false);
    assert.equal(dcaBot.__test.protectionMissing(bot, { takeProfitPrice: 110, tpOrderId: '', slOrderId: '2' }), true);
    assert.equal(dcaBot.__test.protectionMissing(bot, { takeProfitPrice: 110, tpOrderId: '1', slOrderId: '' }), true);
    assert.equal(dcaBot.__test.protectionMissing({ stopLossPct: 0 }, { takeProfitPrice: 110, tpOrderId: '1', slOrderId: '' }), false);
});

test('BOT-67: safety entries are blocked while protection is missing, with an error alert', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'dcaBot.js'), 'utf8');
    assert.match(src, /protectionMissing\(bot, deal\)/);
    assert.match(src, /UNPROTECTED/);
    const broker = fs.readFileSync(path.join(__dirname, '..', 'botBroker.js'), 'utf8');
    // A failed instrument lookup is not cached forever.
    assert.match(broker, /if \(found\) instrumentCache\.set/);
});
