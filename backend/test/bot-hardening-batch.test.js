'use strict';

// BOT-66 (Binance code:200 success), BOT-33 (drawdown 0/negative save semantics),
// BOT-39 (dead executeSignal direct-trade path removed).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { isBinanceErrorPayload } = require('../utils/binanceResult');
const { Strategy } = require('../models');
const router = require('../strategy_routes');

const ID_A = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const leanQuery = (value) => ({ lean: async () => value, select() { return this; }, sort() { return this; } });
function route(method, pathName) {
    const layer = router.stack.find((l) => l.route && l.route.path === pathName && l.route.methods[method]);
    assert.ok(layer, `route ${method.toUpperCase()} ${pathName} exists`);
    return layer.route.stack.map((s) => s.handle);
}
async function invoke(method, pathName, { params = {}, body = {}, session = { userId: 'u1' } } = {}) {
    const handlers = route(method, pathName);
    const out = { statusCode: 200, body: null };
    const res = { status(c) { out.statusCode = c; return res; }, json(b) { out.body = b; return res; } };
    const req = { params, body, session, query: {}, originalUrl: '/api/strategy' };
    let i = 0;
    const next = async (err) => { if (err) throw err; const h = handlers[i++]; if (h) await h(req, res, next); };
    await next();
    return out;
}

test('BOT-66: Binance payloads with code 200 are success; negative/error codes remain failures', () => {
    assert.equal(isBinanceErrorPayload({ code: 200, msg: 'success' }), false);
    assert.equal(isBinanceErrorPayload({ code: '200', msg: 'success' }), false);
    assert.equal(isBinanceErrorPayload({ code: -1121, msg: 'Invalid symbol.' }), true);
    assert.equal(isBinanceErrorPayload({ code: -2010, msg: 'Insufficient margin.' }), true);
    assert.equal(isBinanceErrorPayload({ code: 0 }), true);
    assert.equal(isBinanceErrorPayload({ orderId: 123 }), false);
    assert.equal(isBinanceErrorPayload(null), false);
    // All shared signed-result checks use the helper (no raw `code !== undefined` left).
    const root = path.join(__dirname, '..');
    for (const file of ['botBroker.js', 'journal_sync.js', 'server.js', 'strategyBot.js']) {
        const src = fs.readFileSync(path.join(root, file), 'utf8');
        assert.ok(!src.includes('result.data?.code !== undefined'), `${file} must not treat any code as failure`);
        assert.ok(src.includes('isBinanceErrorPayload(result.data)'), `${file} uses the shared payload check`);
    }
    const binanceSrc = fs.readFileSync(path.join(root, 'binance.js'), 'utf8');
    assert.match(binanceSrc, /data\.code === undefined \|\| Number\(data\.code\) === 200/);
});

test('BOT-33: strategy save rejects negative drawdown limits and preserves 0 (off) round-trip', async () => {
    const origCreate = Strategy.create; const origFindOne = Strategy.findOne; const origFindOneAndUpdate = Strategy.findOneAndUpdate;
    const created = [];
    const updates = [];
    Strategy.create = async (doc) => { created.push(doc); return { _id: ID_A, ...doc }; };
    try {
        // Create: negative rejected with 400, nothing stored.
        let out = await invoke('post', '/', { body: { name: 'S', dailyDrawdownLimit: -5, coins: ['BTCUSDT'] } });
        assert.equal(out.statusCode, 400);
        assert.match(out.body.error, /Daily drawdown limit must be 0 \(off\) or a positive number/);
        assert.equal(created.length, 0);
        out = await invoke('post', '/', { body: { name: 'S', maxDrawdownLimit: -1, coins: ['BTCUSDT'] } });
        assert.equal(out.statusCode, 400);
        assert.equal(created.length, 0);
        // Create: explicit 0 stays 0 (guard off), 50 stays 50.
        // BOT-26/STRAT-04: a valid strategy needs explicit rules with an entry action.
        const okBlocks = {
            filters: [],
            ifBlocks: [{ type: 'if', conditions: [{ type: 'RSI', params: { period: 14, condition: '<', value: 30 } }], actions: [{ type: 'ENTER_POSITION', params: { direction: 'long', sizeType: 'fixed_usdt', sizeValue: 100, leverage: 1 } }] }],
            exitConditions: [],
        };
        out = await invoke('post', '/', { body: { name: 'Off', dailyDrawdownLimit: 0, maxDrawdownLimit: 0, coins: ['BTCUSDT'], blocks: okBlocks } });
        assert.equal(out.statusCode, 200, out.body && out.body.error);
        assert.equal(created[0].dailyDrawdownLimit, 0);
        assert.equal(created[0].maxDrawdownLimit, 0);
        out = await invoke('post', '/', { body: { name: 'On', dailyDrawdownLimit: 50, coins: ['BTCUSDT'], blocks: okBlocks } });
        assert.equal(out.statusCode, 200, out.body && out.body.error);
        assert.equal(created[1].dailyDrawdownLimit, 50);
    } finally { Strategy.create = origCreate; }

    Strategy.findOne = () => leanQuery({ _id: ID_A, userId: 'u1', assetClass: 'crypto', exchange: 'binance', blocks: {} });
    Strategy.findOneAndUpdate = async (f, u) => { updates.push(u.$set); return { _id: ID_A, ...u.$set }; };
    try {
        let out = await invoke('put', '/:id', { params: { id: ID_A }, body: { dailyDrawdownLimit: -1 } });
        assert.equal(out.statusCode, 400);
        assert.equal(updates.length, 0);
        out = await invoke('put', '/:id', { params: { id: ID_A }, body: { dailyDrawdownLimit: 0 } });
        assert.equal(out.statusCode, 200);
        assert.equal(updates[0].dailyDrawdownLimit, 0);
        out = await invoke('put', '/:id', { params: { id: ID_A }, body: { dailyDrawdownLimit: 75 } });
        assert.equal(out.statusCode, 200);
        assert.equal(updates[1].dailyDrawdownLimit, 75);
    } finally { Strategy.findOne = origFindOne; Strategy.findOneAndUpdate = origFindOneAndUpdate; }

    // Frontend contract: 0 loads as "0" and saves as 0 (no `|| 50`).
    const fe = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'src', 'pages', 'Strategy.jsx'), 'utf8');
    assert.match(fe, /setDrawdownLimit\(s\.dailyDrawdownLimit != null && s\.dailyDrawdownLimit !== '' \? String\(s\.dailyDrawdownLimit\) : '50'\)/);
    assert.ok(!fe.includes('parseFloat(drawdownLimit) || 50'));
    assert.match(fe, /String\(drawdownLimit \?\? ''\)\.trim\(\) === '' \? 50 : Number\(drawdownLimit\)/);
});

test('BOT-39: dead executeSignal direct-execution path is removed and trade mode stays rejected', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'tradingViewWebhook.js'), 'utf8');
    assert.ok(!/function\s+executeSignal/.test(src), 'executeSignal function is gone');
    assert.ok(!/executeSignal\s*\(/.test(src), 'no call to executeSignal remains');
    assert.ok(!/placeExternalOrder|closeExternalPosition|getBybitPositions/.test(src), 'direct-execution helpers are not imported/used');
    assert.match(src, /if \(doc\.mode === 'trade'\) return res\.status\(400\)/);
    assert.match(src, /if \(body\.mode === 'trade'\)/);
    assert.match(src, /Unsupported webhook mode/);
    assert.ok(!/res\.json\(\{ ok: true, mode: 'trade'/.test(src), 'no success response for trade mode');
});
