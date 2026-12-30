'use strict';

// BOT-27: unknown / cross-venue trading accounts are rejected with 400 instead
// of being silently cleared (which used to fall back to legacy live routing).
const test = require('node:test');
const assert = require('node:assert/strict');
const { Strategy, BotTrade, BotLog } = require('../models');
const router = require('../strategy_routes');

const ID = 'aaaaaaaaaaaaaaaaaaaaaaaa';

function route(method, pathName) {
    const layer = router.stack.find((l) => l.route && l.route.path === pathName && l.route.methods[method]);
    assert.ok(layer, `route ${method.toUpperCase()} ${pathName} exists`);
    return layer.route.stack.map((s) => s.handle);
}
async function invoke(method, pathName, { params = {}, query = {}, body = {}, session = { userId: 'u1' } } = {}) {
    const handlers = route(method, pathName);
    const out = { statusCode: 200, body: null };
    const res = {
        status(code) { out.statusCode = code; return res; },
        json(body) { out.body = body; return res; },
        send(body) { out.body = body; return res; },
    };
    const req = { params, query, body, session, originalUrl: '/api/strategy' };
    let i = 0;
    const next = async (err) => {
        if (err) throw err;
        const h = handlers[i++];
        if (h) await h(req, res, next);
    };
    await next();
    return out;
}
const leanQuery = (value) => ({ lean: async () => value, select() { return this; }, sort() { return this; } });

test('BOT-27: creating a strategy rejects unknown or cross-venue accounts with 400 and never saves them', async () => {
    const origCreate = Strategy.create;
    let created = 0;
    Strategy.create = async (doc) => { created += 1; return doc; };
    try {
        const invalid = [
            [{ assetClass: 'crypto', exchangeAccount: 'bybit:mainnet' }, /does not match a crypto strategy/],
            [{ assetClass: 'crypto', exchangeAccount: 'binance:testnet' }, /not available/],
            [{ assetClass: 'crypto', exchangeAccount: 'oanda:live' }, /does not match a crypto strategy/],
            [{ assetClass: 'crypto', exchangeAccount: 'binance:mainnet:extra' }, /Unknown trading account/],
            [{ assetClass: 'crypto', exchangeAccount: 'binance:paper' }, /Unknown trading account/],
            [{ assetClass: 'forex', exchangeAccount: 'binance:mainnet' }, /does not match a forex strategy/],
            [{ assetClass: 'forex', exchangeAccount: 'oanda:practice' }, /not available/],
        ];
        for (const [body, rx] of invalid) {
            const out = await invoke('post', '/', { body });
            assert.equal(out.statusCode, 400, `expected 400 for ${body.assetClass}/${body.exchangeAccount}`);
            assert.match(out.body.error, rx);
        }
        assert.equal(created, 0, 'no invalid account may reach Strategy.create');

        // Valid accounts still save with the canonical ids.
        const cases = [
            [{ assetClass: 'crypto', exchangeAccount: 'binance:mainnet' }, 'binance:mainnet'],
            [{ assetClass: 'crypto', exchangeAccount: 'binance' }, 'binance:mainnet'],
            [{ assetClass: 'crypto', exchangeAccount: 'demo' }, 'demo:paper'],
            [{ assetClass: 'crypto', exchangeAccount: '' }, ''],
            [{ assetClass: 'forex', exchangeAccount: 'oanda:live' }, 'oanda:live'],
            [{ assetClass: 'forex', exchangeAccount: 'oanda' }, 'oanda:live'],
            [{ assetClass: 'forex', exchangeAccount: 'demo:paper' }, 'demo:paper'],
        ];
        for (const [body, expected] of cases) {
            const before = created;
            // BOT-26/STRAT-04: a valid strategy needs explicit coins + rules too.
            const payload = {
                ...body,
                coins: body.assetClass === 'forex' ? ['EUR_USD'] : ['BTCUSDT'],
                blocks: {
                    filters: [],
                    ifBlocks: [{
                        type: 'if',
                        conditions: [{ type: 'RSI', params: { period: 14, condition: '<', value: 30 } }],
                        actions: [{ type: 'ENTER_POSITION', params: { direction: 'long', sizeType: 'fixed_usdt', sizeValue: 100, leverage: 1, stopMode: 'percent', slPct: 1, tpMode: 'rr', tpRr: 2 } }],
                    }],
                    exitConditions: [],
                },
            };
            const out = await invoke('post', '/', { body: payload });
            assert.equal(out.statusCode, 200, `expected 200 for ${body.assetClass}/${body.exchangeAccount || '(empty)'}: ${out.body && out.body.error}`);
            assert.equal(created, before + 1);
            assert.equal(out.body.strategy.exchangeAccount, expected);
        }
    } finally {
        Strategy.create = origCreate;
    }
});

test('BOT-27: updating a strategy account rejects invalid values with 400 and never updates', async () => {
    const origFind = Strategy.findOne;
    const origUpdate = Strategy.findOneAndUpdate;
    const origTradeFind = BotTrade.find;
    const origLogCreate = BotLog.create;
    const existing = { _id: ID, userId: 'u1', assetClass: 'crypto', venue: 'binance', exchange: 'binance', exchangeAccount: 'demo:paper' };
    let updates = 0;
    Strategy.findOne = () => leanQuery(existing);
    Strategy.findOneAndUpdate = async (filter, update) => { updates += 1; return { ...existing, ...update.$set, configVersion: 1 }; };
    BotTrade.find = () => leanQuery([]);
    BotLog.create = async () => ({});
    try {
        let out = await invoke('put', '/:id', { params: { id: ID }, body: { exchangeAccount: 'oanda:live' } });
        assert.equal(out.statusCode, 400);
        assert.match(out.body.error, /does not match a crypto strategy/);
        assert.equal(updates, 0, 'invalid account must not reach findOneAndUpdate');

        out = await invoke('put', '/:id', { params: { id: ID }, body: { exchangeAccount: 'binance:testnet' } });
        assert.equal(out.statusCode, 400);
        assert.equal(updates, 0);

        // Valid switch to live keeps exchange/venue in sync and canonicalises the id.
        out = await invoke('put', '/:id', { params: { id: ID }, body: { exchangeAccount: 'binance' } });
        assert.equal(out.statusCode, 200);
        assert.equal(updates, 1);
        assert.equal(out.body.strategy.exchangeAccount, 'binance:mainnet');
        assert.equal(out.body.strategy.venue, 'binance');
        assert.equal(out.body.strategy.exchange, 'binance');
    } finally {
        Strategy.findOne = origFind;
        Strategy.findOneAndUpdate = origUpdate;
        BotTrade.find = origTradeFind;
        BotLog.create = origLogCreate;
    }
});
