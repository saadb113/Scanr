'use strict';

// DCA-29: deploy/edit rejects shape-valid but unknown, wrong-venue or non-tradable symbols.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const botBroker = require('../botBroker');
const routes = require('../dca_routes');
const { assertSymbolTradable } = routes;

const cfg = (over = {}) => ({ symbol: 'BTCUSDT', venue: 'binance', exchangeAccount: 'demo:paper', ...over });

function withBroker(broker, fn) {
    const orig = botBroker.getBroker;
    botBroker.getBroker = async () => broker;
    return Promise.resolve().then(fn).finally(() => { botBroker.getBroker = orig; });
}

test('DCA-29: unknown, wrong-venue and non-tradable symbols are rejected at deploy/edit; a tradable symbol passes', async () => {
    await assert.rejects(() => assertSymbolTradable('u1', cfg({ symbol: 'NOTREALUSDT' })), /"NOTREALUSDT" is not a known instrument/);
    await assert.rejects(() => assertSymbolTradable('u1', cfg({ symbol: 'EUR_USD' })), /"EUR_USD" is a forex symbol — deploy it on the OANDA venue/);
    await assert.rejects(() => assertSymbolTradable('u1', cfg({ symbol: 'BTCUSDT', venue: 'oanda', exchangeAccount: 'demo:paper' })),
        /OANDA symbols look like EUR_USD|"BTCUSDT" is not an OANDA forex\/metals instrument/);

    // Known symbol but the venue reports it as not tradable → clear 400-style error.
    await withBroker({ getFilters: async () => { throw new Error('Invalid symbol.'); } }, async () => {
        await assert.rejects(() => assertSymbolTradable('u1', cfg({ symbol: 'BTCUSDT' })),
            /"BTCUSDT" is not tradable on Binance right now \(Invalid symbol\.\)/);
    });
    // Known symbol, exchange returns no usable filters → rejected rather than deployed.
    await withBroker({ getFilters: async () => ({ stepSize: 0, tickSize: 0 }) }, async () => {
        await assert.rejects(() => assertSymbolTradable('u1', cfg({ symbol: 'BTCUSDT' })), /no market filters returned/);
    });
    // Account not connected → the broker error is surfaced, not swallowed.
    const origBrokerDesc = Object.getOwnPropertyDescriptor(botBroker, 'getBroker');
    try {
        botBroker.getBroker = async () => { throw new Error('Connect Binance before deploying this bot.'); };
        await assert.rejects(() => assertSymbolTradable('u1', cfg()), /Connect Binance before deploying this bot/);
    } finally { Object.defineProperty(botBroker, 'getBroker', origBrokerDesc); }

    // Tradable crypto symbol with real filters → passes.
    await withBroker({ getFilters: async (s) => ({ stepSize: 0.001, tickSize: 0.1, minQty: 0.001, symbol: s }) }, async () => {
        assert.equal(await assertSymbolTradable('u1', cfg()), true);
    });
    // Tradable forex symbol on OANDA venue → passes.
    await withBroker({ getFilters: async () => ({ stepSize: 1, tickSize: 0.00001 }) }, async () => {
        assert.equal(await assertSymbolTradable('u1', cfg({ symbol: 'EUR_USD', venue: 'oanda', exchangeAccount: 'demo:paper' })), true);
    });
});

test('DCA-29: the DCA create and edit routes call the tradability check before saving or starting', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'dca_routes.js'), 'utf8');
    const postIdx = src.indexOf("router.post('/', async");
    const postBlock = src.slice(postIdx, src.indexOf("router.put('/:id'", postIdx));
    assert.ok(postBlock.indexOf('await assertSymbolTradable(') > -1 && postBlock.indexOf('await assertSymbolTradable(') < postBlock.indexOf('DcaBot.create('),
        'create validates tradability before creating/starting the bot');
    const putIdx = src.indexOf("router.put('/:id'");
    const putBlock = src.slice(putIdx, src.indexOf('router.post(\'/:id/pause\'', putIdx));
    assert.ok(putBlock.includes('await assertSymbolTradable('), 'edit validates tradability too');
});
