'use strict';

// TERM-12/13 + DASH-02/06 + SYS-31: shared blank/keep/clear/invalid protection semantics and
// side-scoped OANDA protection/close requests. No network: global.fetch is mocked.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { parseProtectionField, parseProtectionBody } = require('../utils/protectionInput');
const oanda = require('../oanda');
const instruments = require('../instruments');

test('TERM-12/13/SYS-31: blank or absent = keep, null/clear flag = clear, invalid values are rejected (never coerced to delete)', () => {
    assert.deepEqual(parseProtectionField({}, 'sl', 'clearSl'), { mode: 'keep', value: null });
    assert.deepEqual(parseProtectionField({ sl: '' }, 'sl', 'clearSl'), { mode: 'keep', value: null });
    assert.deepEqual(parseProtectionField({ sl: '   ' }, 'sl', 'clearSl'), { mode: 'keep', value: null });
    assert.deepEqual(parseProtectionField({ sl: null }, 'sl', 'clearSl'), { mode: 'clear', value: 0 });
    assert.deepEqual(parseProtectionField({ clearSl: true }, 'sl', 'clearSl'), { mode: 'clear', value: 0 });
    assert.deepEqual(parseProtectionField({ sl: '98.5' }, 'sl', 'clearSl'), { mode: 'set', value: 98.5 });
    for (const bad of ['abc', -5, 'NaN', NaN, Infinity, 0, '0', false, true, {}]) {
        assert.throws(() => parseProtectionField({ sl: bad }, 'sl', 'clearSl'), /Stop-loss must be a positive number/, `sl=${String(bad)} must be rejected`);
    }
    assert.throws(() => parseProtectionField({ tp: -1 }, 'tp', 'clearTp'), /Take-profit must be a positive number/);
    // Both legs blank/absent → explicit 400-style error, not a silent no-op or delete.
    assert.throws(() => parseProtectionBody({ sl: '', tp: '' }), /Enter a stop loss or take profit price/);
    // Editing only TP with SL blank → SL keep, TP set.
    assert.deepEqual(parseProtectionBody({ sl: '', tp: 112 }), { sl: { mode: 'keep', value: null }, tp: { mode: 'set', value: 112 } });
    // Explicit clear of one leg is the only way to remove it.
    assert.deepEqual(parseProtectionBody({ clearTp: true }), { sl: { mode: 'keep', value: null }, tp: { mode: 'clear', value: 0 } });
});

test('DASH-06/SYS-31 on OANDA: editing only TP sends only takeProfit (old stop stays); wrong-side rounds/invalid side are rejected before any PUT', async () => {
    const originalFetch = global.fetch;
    const originalGetInstrument = instruments.getInstrument;
    instruments.getInstrument = async (symbol) => ({ symbol, displayPrecision: /^XAU/.test(symbol) ? 2 : 5, contractSize: 100000 });
    const calls = [];
    global.fetch = async (url, options = {}) => {
        const u = String(url); calls.push({ url: u, method: options.method || 'GET', body: options.body ? JSON.parse(options.body) : null });
        const json = (status, body) => ({ ok: status < 400, status, text: async () => JSON.stringify(body) });
        if (u.includes('/openTrades')) return json(200, { trades: [
            { id: 'T1', instrument: 'EUR_USD', currentUnits: '1000', initialUnits: '1000', price: '1.1000', state: 'OPEN' },
            { id: 'T2', instrument: 'EUR_USD', currentUnits: '-1000', initialUnits: '-1000', price: '1.1000', state: 'OPEN' },
        ] });
        if (u.includes('/pricing')) return json(200, { prices: [{ instrument: 'EUR_USD', bid: '1.0999', ask: '1.1001', closeoutBid: '1.0999', closeoutAsk: '1.1001', time: '2026-12-30T10:00:00Z' }] });
        if (/\/trades\/T\d+\/orders/.test(u)) return json(200, { stopLossOrderTransaction: { id: '1' }, takeProfitOrderTransaction: { id: '2' } });
        return json(404, { errorMessage: 'unexpected ' + u });
    };
    const store = { practice: false, apiToken: 'test-token-not-real', accountId: '001-001-0000000-001' };
    try {
        // Blank SL (omitted) + new TP → only takeProfit present in the OANDA request.
        await oanda.setProtection(store, 'EUR_USD', { sl: undefined, tp: 1.2, side: 'Buy' });
        const put = calls.find((c) => c.method === 'PUT');
        assert.ok(put, 'PUT issued');
        assert.equal(put.body.takeProfit.price, '1.20000');
        assert.equal(Object.prototype.hasOwnProperty.call(put.body, 'stopLoss'), false, 'old stop-loss must not be touched when SL is blank/omitted');

        // Invalid side / wrong-side trigger / malformed numbers rejected before ANY PUT.
        calls.length = 0;
        await assert.rejects(() => oanda.setProtection(store, 'EUR_USD', { sl: 95, side: 'sideways' }), /Side must be/);
        await assert.rejects(() => oanda.setProtection(store, 'EUR_USD', { sl: 1.105, side: 'Buy' }), /Stop-loss must be below/); // long SL above price
        await assert.rejects(() => oanda.setProtection(store, 'EUR_USD', { tp: 1.09, side: 'Buy' }), /Take-profit must be above/);
        await assert.rejects(() => oanda.setProtection(store, 'EUR_USD', { sl: 'abc', side: 'Buy' }), /Stop-loss must be a positive number/);
        await assert.rejects(() => oanda.setProtection(store, 'EUR_USD', { sl: 1.095, side: 'Sell' }), /Stop-loss must be above/); // short SL below price
        assert.equal(calls.filter((c) => c.method === 'PUT').length, 0, 'no OANDA request sent for invalid protection input');
    } finally { global.fetch = originalFetch; instruments.getInstrument = originalGetInstrument; }
});

test('DASH-02/TERM-06 on OANDA: side-less close rejects hedge ambiguity; a named side or single-sided position closes only that leg', async () => {
    const originalFetch = global.fetch;
    let openTrades = [];
    const puts = [];
    global.fetch = async (url, options = {}) => {
        const u = String(url); const method = options.method || 'GET';
        const json = (status, body) => ({ ok: status < 400, status, text: async () => JSON.stringify(body) });
        if (u.includes('/openTrades')) return json(200, { trades: openTrades });
        if (method === 'PUT' && u.includes('/positions/EUR_USD/close')) { puts.push(JSON.parse(options.body)); return json(200, { lastTransactionID: '10', orderCreateTransaction: { id: '9', type: 'MARKET_ORDER', units: '-1000', time: '2026-12-30T10:00:00Z' }, orderFillTransaction: { id: '10', orderID: '9', instrument: 'EUR_USD', units: '-1000', price: '1.1', pl: '5', time: '2026-12-30T10:00:00.1Z', tradesClosed: [{ tradeID: 'T1', units: '1000', realizedPL: '5' }] } }); }
        return json(404, {});
    };
    const store = { practice: false, apiToken: 'test-token-not-real', accountId: '001-001-0000000-001' };
    try {
        // Both hedge legs open → side-less close is rejected and closes nothing.
        openTrades = [
            { id: 'T1', instrument: 'EUR_USD', currentUnits: '1000', initialUnits: '1000' },
            { id: 'T2', instrument: 'EUR_USD', currentUnits: '-500', initialUnits: '-500' },
        ];
        await assert.rejects(() => oanda.closePosition(store, 'EUR_USD'), /specify side/i);
        assert.equal(puts.length, 0, 'no position close request sent');

        // Named side closes only that leg (short → shortUnits only).
        await oanda.closePosition(store, 'EUR_USD', { side: 'sell', units: 'ALL' });
        assert.equal(puts.length, 1);
        assert.equal(puts[0].shortUnits, 'ALL');
        assert.equal(puts[0].longUnits, undefined, 'long hedge leg must not be included');

        // One-sided long position, no side given → closes only longUnits (never both).
        puts.length = 0;
        openTrades = [{ id: 'T1', instrument: 'EUR_USD', currentUnits: '1000', initialUnits: '1000' }];
        await oanda.closePosition(store, 'EUR_USD', { units: 'ALL' });
        assert.equal(puts.length, 1);
        assert.equal(puts[0].longUnits, 'ALL');
        assert.equal(puts[0].shortUnits, undefined);

        // Invalid side text rejected.
        await assert.rejects(() => oanda.closePosition(store, 'EUR_USD', { side: 'sideways', units: 'ALL' }), /Close side must be/);
        assert.equal(puts.length, 1, 'invalid side sent no close request');
    } finally { global.fetch = originalFetch; }
});

test('DASH-06/SYS-31 source contract: OANDA and demo protection routes use the shared parser; demo/both frontends send the position side', () => {
    const root = path.join(__dirname, '..');
    const oandaRoutes = fs.readFileSync(path.join(root, 'oanda_routes.js'), 'utf8');
    assert.match(oandaRoutes, /parseProtectionBody\(req\.body \|\| \{\}\)/);
    assert.ok(!/Number\(req\.body\.sl\) \|\| 0/.test(oandaRoutes), 'OANDA route must not coerce invalid SL to 0/delete');
    const demo = fs.readFileSync(path.join(root, 'demo_broker.js'), 'utf8');
    const setProt = demo.slice(demo.indexOf('async function setProtection'), demo.indexOf('async function getActualClose'));
    assert.match(setProt, /parseProtectionBody\(body\)/);
    assert.match(setProt, /Position side \(Buy\/Sell\) is required/);
    assert.ok(!/Number\(body\.sl\) \|\| 0/.test(setProt), 'demo must not coerce invalid SL to 0/delete');
    const close = demo.slice(demo.indexOf('async function closePosition'), demo.indexOf('async function cancelOrder'));
    assert.match(close, /Close side \(Buy\/Sell\) is required/);
    assert.match(close, /side: sideFilter/);
    const modal = fs.readFileSync(path.join(root, '..', 'frontend', 'src', 'components', 'trading', 'ModifyPositionModal.jsx'), 'utf8');
    assert.ok(modal.indexOf("demo ? '/api/demo/terminal/protection'") < modal.indexOf("exchange === 'oanda' ? '/api/oanda/terminal/protection'"), 'demo is checked before OANDA (DASH-01)');
    assert.match(modal, /side: position\.side/);
    const positions = fs.readFileSync(path.join(root, '..', 'frontend', 'src', 'components', 'trading', 'PositionsList.jsx'), 'utf8');
    assert.match(positions, /side, units: closeQty, quantity: closeQty/);
    const terminal = fs.readFileSync(path.join(root, '..', 'frontend', 'src', 'pages', 'Terminal.jsx'), 'utf8');
    assert.match(terminal, /symbol: chartPosition\.symbol, side: chartPosition\.side, assetClass: '(forex|crypto)', accountId: activeAccountId \};/); // TERM-38 single-leg + C2 explicit market
    assert.match(terminal, /if \(tp !== undefined\) body\.tp = tp;/);
});
