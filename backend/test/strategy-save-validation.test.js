'use strict';

// BOT-26 / STRAT-04: server-side strategy save validation against the block registry.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { Strategy } = require('../models');
const router = require('../strategy_routes');
const registry = require('../utils/blockRegistry');

const ID = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const RSI_OK = { type: 'RSI', params: { period: 14, condition: '<', value: 30 } };
const ENTER_OK = { type: 'ENTER_POSITION', params: { direction: 'long', sizeType: 'fixed_usdt', sizeValue: 100, leverage: 1 } };
const ENTER_LEV = (extra = {}) => ({ type: 'ENTER_POSITION', params: { direction: 'long', sizeType: 'fixed_usdt', sizeValue: 100, leverage: 10, ...extra } });
const strategyBlocks = (actions = [ENTER_OK], conditions = [RSI_OK]) => ({
    filters: [],
    ifBlocks: [{ type: 'if', conditions, actions }],
    exitConditions: [],
});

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

test('BOT-26: a valid strategy passes validation (filters, IF entry, exit conditions, legacy shape)', () => {
    const ok = registry.validateBlocks({
        filters: [{ type: 'RSI', params: { period: 14, condition: '>', value: 40 } }],
        ifBlocks: [{ type: 'if', conditions: [RSI_OK], actions: [ENTER_OK, { type: 'STOP_LOSS', params: { type: 'points', value: 5 } }] }],
        exitConditions: [{ type: 'RSI', params: { period: 14, condition: '>', value: 70 } }],
    });
    assert.deepEqual(ok.errors, []);
    assert.equal(ok.hasEntry, true);
    // Legacy top-level { conditions, actions } shape is still accepted.
    const legacy = registry.validateBlocks({ conditions: [RSI_OK], actions: [{ type: 'ENTER_LONG', params: {} }] });
    assert.deepEqual(legacy.errors, []);
    assert.equal(legacy.hasEntry, true);
});

test('BOT-26: unknown blocks, invalid params, missing entry/conditions/actions are rejected with field paths', () => {
    // Unknown condition block.
    let res = registry.validateBlocks(strategyBlocks([ENTER_OK], [{ type: 'MOON_PHASE', params: {} }]));
    assert.ok(res.errors.some((e) => /Unknown or invalid condition block "MOON_PHASE"/.test(e.message) && e.path === 'blocks.ifBlocks[0].conditions[0]'));

    // Unknown action block.
    res = registry.validateBlocks(strategyBlocks([{ type: 'FIRE_MOON', params: {} }]));
    assert.ok(res.errors.some((e) => /Unknown or invalid action block "FIRE_MOON"/.test(e.message)));

    // Negative period.
    res = registry.validateBlocks(strategyBlocks([ENTER_OK], [{ type: 'RSI', params: { period: -5, condition: '<', value: 30 } }]));
    assert.ok(res.errors.some((e) => /RSI\.period must be at least 2/.test(e.message)));
    // Non-integer period.
    res = registry.validateBlocks(strategyBlocks([ENTER_OK], [{ type: 'RSI', params: { period: 14.5, condition: '<', value: 30 } }]));
    assert.ok(res.errors.some((e) => /RSI\.period must be a whole number/.test(e.message)));
    // Non-numeric value.
    res = registry.validateBlocks(strategyBlocks([ENTER_OK], [{ type: 'RSI', params: { period: 14, condition: '<', value: 'abc' } }]));
    assert.ok(res.errors.some((e) => /RSI\.value must be a number/.test(e.message)));
    // Invalid select option.
    res = registry.validateBlocks(strategyBlocks([ENTER_OK], [{ type: 'RSI', params: { period: 14, condition: '~', value: 30 } }]));
    assert.ok(res.errors.some((e) => /RSI\.condition must be one of/.test(e.message)));
    // Huge size / oversized leverage.
    res = registry.validateBlocks(strategyBlocks([ENTER_LEV({ sizeValue: 1e12, slPct: 1, stopMode: 'percent' })]));
    assert.ok(res.errors.some((e) => /ENTER_POSITION\.sizeValue must be at most 10000000/.test(e.message)));
    res = registry.validateBlocks(strategyBlocks([ENTER_LEV({ leverage: 200, slPct: 1, stopMode: 'percent' })]));
    assert.ok(res.errors.some((e) => /ENTER_POSITION\.leverage must be at most 125/.test(e.message)));

    // No entry action at all.
    res = registry.validateBlocks(strategyBlocks([{ type: 'EXIT_POSITION', params: {} }]));
    assert.ok(res.errors.some((e) => /needs at least one entry action/.test(e.message)));
    // No IF branches at all.
    res = registry.validateBlocks({ filters: [], ifBlocks: [], exitConditions: [] });
    assert.ok(res.errors.some((e) => /Add at least one IF branch/.test(e.message)));
    // Empty conditions / empty actions.
    res = registry.validateBlocks({ filters: [], ifBlocks: [{ type: 'if', conditions: [], actions: [ENTER_OK] }], exitConditions: [] });
    assert.ok(res.errors.some((e) => /IF branch needs at least one condition/.test(e.message)));
    res = registry.validateBlocks({ filters: [], ifBlocks: [{ type: 'if', conditions: [RSI_OK], actions: [] }], exitConditions: [] });
    assert.ok(res.errors.some((e) => /IF branch needs at least one action/.test(e.message)));
    // ELSE must be last; ELSE with conditions rejected.
    res = registry.validateBlocks({ filters: [], ifBlocks: [
        { type: 'else', conditions: [], actions: [ENTER_OK] },
        { type: 'if', conditions: [RSI_OK], actions: [ENTER_OK] },
    ], exitConditions: [] });
    assert.ok(res.errors.some((e) => /ELSE must be the last branch/.test(e.message)));
    // Filters zone refuses condition-only blocks (RSI_CROSS is conditions-only).
    res = registry.validateBlocks({ filters: [{ type: 'RSI_CROSS', params: { period: 14, level: 50, direction: 'cross_above' } }], ifBlocks: [{ type: 'if', conditions: [RSI_OK], actions: [ENTER_OK] }], exitConditions: [] });
    assert.ok(res.errors.some((e) => /cannot be used in Filters/.test(e.message)));
    // Legacy STOP_LOSS with an unknown type.
    res = registry.validateBlocks(strategyBlocks([ENTER_OK, { type: 'STOP_LOSS', params: { type: 'vibes', value: 5 } }]));
    assert.ok(res.errors.some((e) => /STOP_LOSS\.type must be one of/.test(e.message)));
});

test('BOT-26/BOT-18: leveraged and forex entries need a stop-loss at save time unless allowNoStop is set', () => {
    let res = registry.validateBlocks(strategyBlocks([ENTER_LEV({ stopMode: 'pnl', slPnl: 0 })]), { cls: 'crypto' });
    assert.ok(res.errors.some((e) => /Leveraged entries \(10x\) require a stop-loss/.test(e.message)));
    res = registry.validateBlocks(strategyBlocks([ENTER_LEV({ stopMode: 'pnl', slPnl: 0, allowNoStop: true })]), { cls: 'crypto' });
    assert.deepEqual(res.errors, [], 'explicit allowNoStop opt-out is accepted');
    res = registry.validateBlocks(strategyBlocks([ENTER_LEV({ stopMode: 'percent', slPct: 2 })]), { cls: 'crypto' });
    assert.deepEqual(res.errors, [], 'a percent stop satisfies the requirement');
    res = registry.validateBlocks(strategyBlocks([ENTER_LEV({ stopMode: 'pnl', slPnl: 0, allowNoStop: 'yes' })]), { cls: 'crypto' });
    assert.ok(res.errors.some((e) => /allowNoStop must be true or false/.test(e.message)));

    // Forex (leverage 1 block still margin-traded).
    res = registry.validateBlocks(strategyBlocks([ENTER_OK]), { cls: 'forex' });
    assert.ok(res.errors.some((e) => /Forex entries are margin-traded and require a stop-loss/.test(e.message)));
    res = registry.validateBlocks(strategyBlocks([{ ...ENTER_OK, params: { ...ENTER_OK.params, stopMode: 'percent', slPct: 1, tpMode: 'rr', tpRr: 2 } }]), { cls: 'forex' });
    assert.deepEqual(res.errors, []);
});

test('BOT-26: custom indicator blocks are accepted with generic param sanity checks', () => {
    let res = registry.validateBlocks(strategyBlocks([ENTER_OK], [{ type: 'CUSTOM:65f1c2d3e4b5a6c7d8e9f001', params: { period: 14, threshold: 2.5 } }]));
    assert.deepEqual(res.errors, []);
    res = registry.validateBlocks(strategyBlocks([ENTER_OK], [{ type: 'CUSTOM:65f1c2d3e4b5a6c7d8e9f001', params: { period: -3 } }]));
    assert.ok(res.errors.some((e) => /whole number between 1 and 5000/.test(e.message)));
});

test('STRAT-04: validateCoins requires an explicit list of known instruments for the asset class', async () => {
    let errs = await registry.validateCoins([], 'crypto');
    assert.ok(errs.some((e) => /Add at least one coin/.test(e.message)));
    errs = await registry.validateCoins(['NOTREALUSDT'], 'crypto');
    assert.ok(errs.some((e) => /Unknown symbol "NOTREALUSDT"/.test(e.message)));
    errs = await registry.validateCoins(['BTCUSDT', 'ETHUSDT', 'SOLUSDT'], 'crypto');
    assert.deepEqual(errs, []);
    errs = await registry.validateCoins(['EUR_USD', 'XAU_USD'], 'forex');
    assert.deepEqual(errs, []);
    errs = await registry.validateCoins(['BTCUSDT'], 'forex');
    assert.ok(errs.some((e) => /is not a forex\/OANDA instrument/.test(e.message)));
    errs = await registry.validateCoins(['EUR_USD'], 'crypto');
    assert.ok(errs.some((e) => /is a forex symbol/.test(e.message)));
});

test('BOT-26/STRAT-04: POST /api/strategy rejects invalid payloads with 400 + field errors and saves nothing', async () => {
    const origCreate = Strategy.create;
    const created = [];
    Strategy.create = async (doc) => { created.push(doc); return { _id: ID, ...doc }; };
    try {
        const invalid = [
            [{ blocks: strategyBlocks([ENTER_OK], [{ type: 'MOON_PHASE', params: {} }]), coins: ['BTCUSDT'] }, /Unknown or invalid condition block/, 'blocks.ifBlocks[0].conditions[0]'],
            [{ blocks: strategyBlocks([ENTER_OK], [{ type: 'RSI', params: { period: -5, condition: '<', value: 30 } }]), coins: ['BTCUSDT'] }, /RSI\.period must be at least 2/, 'blocks.ifBlocks[0].conditions[0]'],
            [{ blocks: strategyBlocks([ENTER_LEV({ sizeValue: 1e12, slPct: 1, stopMode: 'percent' })]), coins: ['BTCUSDT'] }, /sizeValue must be at most 10000000/, 'blocks.ifBlocks[0].actions[0]'],
            [{ blocks: strategyBlocks([{ type: 'EXIT_POSITION', params: {} }]), coins: ['BTCUSDT'] }, /needs at least one entry action/, 'blocks.ifBlocks'],
            [{ blocks: strategyBlocks([ENTER_OK]), coins: ['NOTREALUSDT'] }, /Unknown symbol "NOTREALUSDT"/, 'coins'],
            [{ blocks: strategyBlocks([ENTER_OK]), coins: [] }, /Add at least one coin/, 'coins'],
            [{ blocks: strategyBlocks([ENTER_OK]) }, /Add at least one coin/, 'coins'],
            [{ blocks: undefined, coins: ['BTCUSDT'] }, /Strategy rules are required/, 'blocks'],
            [{ blocks: strategyBlocks([ENTER_LEV({ stopMode: 'pnl', slPnl: 0 })]), coins: ['BTCUSDT'] }, /Leveraged entries \(10x\) require a stop-loss/, 'blocks.ifBlocks[0].actions[0]'],
        ];
        for (const [body, rx, path] of invalid) {
            const out = await invoke('post', '/', { body });
            assert.equal(out.statusCode, 400, `expected 400 for ${JSON.stringify(body).slice(0, 80)}: ${out.body && out.body.error}`);
            assert.match(out.body.error, rx);
            assert.ok(Array.isArray(out.body.errors) && out.body.errors.some((e) => e.path === path), `field error path ${path} present`);
        }
        assert.equal(created.length, 0, 'no invalid strategy reached Strategy.create');

        // Valid payload saves.
        const out = await invoke('post', '/', { body: { name: 'Valid', blocks: strategyBlocks([ENTER_OK]), coins: ['BTCUSDT'] } });
        assert.equal(out.statusCode, 200, out.body && out.body.error);
        assert.equal(created.length, 1);
        assert.deepEqual(created[0].coins, ['BTCUSDT']);
    } finally {
        Strategy.create = origCreate;
    }
});

test('BOT-26/STRAT-04: PUT /api/strategy/:id validates edited rules and coins with the same registry', async () => {
    const origFind = Strategy.findOne;
    const origUpdate = Strategy.findOneAndUpdate;
    const existing = { _id: ID, userId: 'u1', assetClass: 'crypto', venue: 'binance', exchange: 'binance', exchangeAccount: 'binance:mainnet', coins: ['BTCUSDT'] };
    let updates = 0;
    Strategy.findOne = () => leanQuery(existing);
    Strategy.findOneAndUpdate = async (filter, update) => { updates += 1; return { ...existing, ...update.$set }; };
    try {
        let out = await invoke('put', '/:id', { params: { id: ID }, body: { blocks: strategyBlocks([{ type: 'EXIT_POSITION', params: {} }]) } });
        assert.equal(out.statusCode, 400);
        assert.match(out.body.error, /needs at least one entry action/);
        out = await invoke('put', '/:id', { params: { id: ID }, body: { blocks: strategyBlocks([ENTER_OK], [{ type: 'NOPE', params: {} }]) } });
        assert.equal(out.statusCode, 400);
        out = await invoke('put', '/:id', { params: { id: ID }, body: { coins: ['FAKECOINUSDT'] } });
        assert.equal(out.statusCode, 400);
        assert.match(out.body.error, /Unknown symbol "FAKECOINUSDT"/);
        out = await invoke('put', '/:id', { params: { id: ID }, body: { coins: [] } });
        assert.equal(out.statusCode, 400);
        assert.equal(updates, 0, 'invalid edits never reach the database');

        out = await invoke('put', '/:id', { params: { id: ID }, body: { blocks: strategyBlocks([ENTER_OK]), coins: ['BTCUSDT', 'ETHUSDT'] } });
        assert.equal(out.statusCode, 200, out.body && out.body.error);
        assert.equal(updates, 1);
    } finally {
        Strategy.findOne = origFind;
        Strategy.findOneAndUpdate = origUpdate;
    }
});

test('BOT-26/STRAT-20: the backend registry matches the Strategy Builder block catalogue exactly', async () => {
    const fePath = path.join(__dirname, '..', '..', 'frontend', 'src', 'utils', 'strategyBlocks.js');
    const fe = await import(pathToFileURL(fePath).href);
    const feTypes = Object.keys(fe.BLOCK_DEFS).sort();
    const beTypes = Object.keys(registry.DEFS).sort();
    assert.deepEqual(beTypes, feTypes, 'same block types on server and builder');
    for (const type of feTypes) {
        const fd = fe.BLOCK_DEFS[type];
        const bd = registry.DEFS[type];
        assert.deepEqual(bd.zones, fd.zones || [], `${type} zones match`);
        const norm = (p) => ({ key: p.key, type: p.type, ...(p.min !== undefined ? { min: p.min } : {}), ...(p.max !== undefined ? { max: p.max } : {}) });
        assert.deepEqual((bd.params || []).map(norm), (fd.params || []).map(norm), `${type} params (key/type/min/max) match`);
        for (let i = 0; i < (fd.params || []).length; i++) {
            const fo = (fd.params[i].options || []).map((o) => (o && typeof o === 'object' ? o.value : o));
            const bo = (bd.params[i].options || []).map((o) => (o && typeof o === 'object' ? o.value : o));
            assert.deepEqual(bo, fo, `${type}.${fd.params[i].key} options match`);
        }
    }
});
