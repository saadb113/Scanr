'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { __test } = require('../tradingViewWebhook');
const { parseAlertBody, normalizeAction, normalizeSymbol, normalizeSignalName, SIGNAL_TTL_MS } = __test;

test('TradingView webhook parses JSON, key/value and plain text alerts', () => {
    const json = parseAlertBody('{"action":"sell","symbol":"ETHUSDT","qty":"0.02"}');
    assert.equal(normalizeAction(json.action), 'sell');
    assert.equal(normalizeSymbol(json.symbol), 'ETHUSDT');

    const keyValue = parseAlertBody('action=close\nsymbol=SOLUSDT');
    assert.equal(normalizeAction(keyValue.action), 'close');
    assert.equal(normalizeSymbol(keyValue.symbol), 'SOLUSDT');

    const plain = parseAlertBody('buy BTCUSDT.P');
    assert.equal(normalizeAction(plain.action), 'buy');
    assert.equal(normalizeSymbol(plain.symbol), 'BTCUSDT');

    const prefixed = parseAlertBody({ action: 'long', symbol: 'BINANCE:BTCUSDT.PERP' });
    assert.equal(normalizeAction(prefixed.action), 'buy');
    assert.equal(normalizeSymbol(prefixed.symbol), 'BTCUSDT');

    assert.equal(normalizeAction('exit'), 'close');
    assert.equal(normalizeAction('hold'), '');
    assert.equal(normalizeSymbol('bad symbol'), 'BADSYMBOL');

    const named = parseAlertBody('action=buy\nsymbol=ETHUSDT\nsignal=My Breakout');
    assert.equal(normalizeSignalName(named.signal), 'mybreakout');
    assert.equal(normalizeSignalName(''), 'default');
    assert.equal(normalizeSignalName('Squeeze!'), 'squeeze');
    assert.equal(SIGNAL_TTL_MS, 10 * 60 * 1000);
});
