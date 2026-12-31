'use strict';

// Regression tests for the 2026-12 bug-audit Phase-1 shared safety fixes.
// No network, no real database, no live orders: only fakes/mocks.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { normalizeAccount, requireProAccess } = require('../botRouteUtils');
const { BotTrade, DemoAccount, DemoOrder } = require('../models');
const brokerLib = require('../botBroker');
const oanda = require('../oanda');
const binanceApi = require('../binance');
const demoBroker = require('../demo_broker');

// ── In-memory fakes for the two mongoose models the paper broker touches ─────
function deepClone(v) { return v == null ? v : JSON.parse(JSON.stringify(v)); }
function installFakeDemoModels() {
    const original = {
        accFindOne: DemoAccount.findOne, accCreate: DemoAccount.create,
        accUpdateOne: DemoAccount.updateOne, accFindOneAndUpdate: DemoAccount.findOneAndUpdate,
        ordFindOne: DemoOrder.findOne, ordFind: DemoOrder.find, ordCreate: DemoOrder.create, ordUpdateOne: DemoOrder.updateOne,
    };
    const state = { accounts: {}, orders: [], seq: 0 };
    const applyUpdate = (target, update) => {
        for (const [k, v] of Object.entries(update || {})) {
            if (k.startsWith('$')) continue;
            target[k] = deepClone(v);
        }
        if (update && update.$inc) for (const [k, v] of Object.entries(update.$inc)) target[k] = (Number(target[k]) || 0) + v;
        return target;
    };
    DemoAccount.findOne = async (q) => deepClone(state.accounts[q.userId] || null);
    DemoAccount.create = async (doc) => { state.accounts[doc.userId] = deepClone(doc); return deepClone(doc); };
    DemoAccount.updateOne = async (q, update) => {
        if (!state.accounts[q.userId]) state.accounts[q.userId] = { userId: q.userId };
        applyUpdate(state.accounts[q.userId], update && update.$set ? update.$set : update);
        return { acknowledged: true, modifiedCount: 1 };
    };
    DemoAccount.findOneAndUpdate = (q, update) => {
        if (!state.accounts[q.userId]) state.accounts[q.userId] = { userId: q.userId };
        applyUpdate(state.accounts[q.userId], update);
        const snapshot = deepClone(state.accounts[q.userId]);
        // Real Mongoose returns a Query: .lean() is chainable and the result is then awaited.
        return { lean: async () => snapshot };
    };
    const matches = (o, f) => Object.entries(f).every(([k, v]) => String(o[k]) === String(v));
    DemoOrder.create = async (doc) => { const d = deepClone(doc); state.orders.push(d); return d; };
    DemoOrder.findOne = (f) => ({ lean: async () => deepClone(state.orders.find((o) => matches(o, f)) || null) });
    DemoOrder.find = (f) => ({ lean: async () => deepClone(state.orders.filter((o) => matches(o, f))) });
    DemoOrder.updateOne = async (f, update) => {
        const o = state.orders.find((x) => matches(x, f));
        if (!o) return { acknowledged: true, modifiedCount: 0 };
        applyUpdate(o, update && update.$set ? update.$set : update);
        return { acknowledged: true, modifiedCount: 1 };
    };
    return { state, restore() { Object.assign(DemoAccount, { findOne: original.accFindOne, create: original.accCreate, updateOne: original.accUpdateOne, findOneAndUpdate: original.accFindOneAndUpdate }); Object.assign(DemoOrder, { findOne: original.ordFindOne, find: original.ordFind, create: original.ordCreate, updateOne: original.ordUpdateOne }); } };
}

test('BOT-27/BOT-47/DCA-19: account resolution is a strict allow-list, never defaults to live', () => {
    assert.deepEqual(normalizeAccount('binance', 'binance:mainnet'), { venue: 'binance', exchangeAccount: 'binance:mainnet' });
    assert.deepEqual(normalizeAccount('oanda', 'oanda:live'), { venue: 'oanda', exchangeAccount: 'oanda:live' });
    assert.deepEqual(normalizeAccount('oanda', 'demo:paper'), { venue: 'oanda', exchangeAccount: 'demo:paper' });
    assert.deepEqual(normalizeAccount('binance', 'demo:paper'), { venue: 'binance', exchangeAccount: 'demo:paper' });
    for (const [v, a] of [['binance', 'binance:testnet'], ['binance', 'demo2'], ['oanda', 'oanda:practice'], ['oanda', 'binance:mainnet'], ['kraken', 'binance:mainnet'], ['binance', ''], ['', 'binance:mainnet'], ['binance', 'garbage']]) {
        assert.throws(() => normalizeAccount(v, a), /valid venue|execution account|not a valid/i, `${v}/${a} must be rejected`);
    }
});

test('BOT-59: Pro-gate failure returns a generic error, not the raw exception message', async () => {
    const OriginalUser = require('../models').User;
    const origFind = OriginalUser.findById;
    OriginalUser.findById = () => { throw new Error('MongoServerError: secret internals at 10.0.0.5'); };
    let status = 0; let body = null;
    const res = { status(s) { status = s; return this; }, json(b) { body = b; return this; } };
    const origErr = console.error; console.error = () => {};
    try {
        const ok = await requireProAccess({ session: { userId: 'u1' } }, res, 'DCA Bot');
        assert.equal(ok, false);
        assert.equal(status, 500);
        assert.ok(!/MongoServerError|10\.0\.0\.5/.test(JSON.stringify(body)), 'internal error must not leak');
    } finally { OriginalUser.findById = origFind; console.error = origErr; }
});

test('DCA-08/GRID-46: kill-switch routes are not licence-gated (source contract)', () => {
    const dcaSrc = fs.readFileSync(path.join(__dirname, '..', 'dca_routes.js'), 'utf8');
    const gridSrc = fs.readFileSync(path.join(__dirname, '..', 'grid_routes.js'), 'utf8');
    const routeBlock = (src, method, p) => {
        const start = src.indexOf(`router.${method}('${p}'`);
        if (start < 0) throw new Error(`route not found: ${method} ${p}`);
        const rest = src.slice(start);
        const next = rest.indexOf('\nrouter.', 1);
        return next < 0 ? rest : rest.slice(0, next);
    };
    const dcaRoute = (method, p) => routeBlock(dcaSrc, method, p);
    const gridRoute = (method, p) => routeBlock(gridSrc, method, p);
    assert.ok(!/requireProAccess/.test(dcaRoute('post', '/:id/pause')));
    assert.ok(!/requireProAccess/.test(dcaRoute('post', '/:id/stop')));
    assert.ok(!/requireProAccess/.test(dcaRoute('post', '/:id/close-deal')));
    assert.ok(!/requireProAccess/.test(dcaRoute('delete', '/:id')));
    assert.ok(!/requireProAccess/.test(gridRoute('post', '/:id/pause')));
    assert.ok(!/requireProAccess/.test(gridRoute('post', '/:id/stop')));
    assert.ok(!/requireProAccess/.test(gridRoute('post', '/:id/close-all')));
    assert.ok(!/requireProAccess/.test(gridRoute('delete', '/:id')));
    // Risk-increasing actions stay gated (if a Pro gate exists at all)
    assert.ok(/requireProAccess/.test(dcaRoute('post', '/')));
    assert.ok(/requireProAccess/.test(gridRoute('post', '/')));
});

test('BOT-04: retired Autopilot / day-agent boot resume never calls start', () => {
    const root = path.join(__dirname, '..');
    const autopilotSrc = fs.readFileSync(path.join(root, 'autopilot.js'), 'utf8');
    const daySrc = fs.readFileSync(path.join(root, 'dayAgent.js'), 'utf8');
    const serverSrc = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
    const apResume = autopilotSrc.slice(autopilotSrc.indexOf('async function resumeOnBoot'));
    const dayResume = daySrc.slice(daySrc.indexOf('async function resumeOnBoot'));
    assert.ok(!/apStart\s*\(/.test(apResume), 'Autopilot boot must not start a session');
    assert.ok(!/startAgent\s*\(/.test(dayResume), 'Day-agent boot must not start a session');
    assert.ok(/updateMany/.test(apResume) && /updateMany/.test(dayResume), 'stale running flags must be cleared');
    const boot = serverSrc.slice(serverSrc.indexOf('await strategyBot.resumeActiveBots()') - 900, serverSrc.indexOf('await strategyBot.resumeActiveBots()'));
    assert.ok(!/await autopilot\.resumeOnBoot\(\)/.test(boot) && !/await dayAgent\.resumeOnBoot\(\)/.test(boot));
});

test('BOT-01/DASH-03: BotTrade accepts every venue the strategy engine writes', () => {
    for (const exchange of ['binance', 'bybit', 'oanda', 'demo']) {
        const doc = new BotTrade({ userId: 'u1', strategyId: 's1', exchange, symbol: 'EUR_USD', side: 'LONG' });
        assert.equal(doc.validateSync(), undefined, `BotTrade exchange=${exchange} must validate`);
    }
    const bad = new BotTrade({ userId: 'u1', strategyId: 's1', exchange: 'made-up', symbol: 'EUR_USD', side: 'LONG' });
    assert.ok(bad.validateSync(), 'unknown exchanges must still be rejected');
});

test('BOT-53: unknown order side is rejected, never coerced to buy', () => {
    assert.equal(brokerLib.normalizeSide('buy'), 'buy');
    assert.equal(brokerLib.normalizeSide('SELL'), 'sell');
    assert.equal(brokerLib.normalizeSide('long'), 'buy');
    assert.equal(brokerLib.normalizeSide('short'), 'sell');
    for (const bad of ['', null, undefined, 'biy', 'hold', 'sideways']) {
        assert.throws(() => brokerLib.normalizeSide(bad), /Unknown order side/);
    }
});

test('BOT-41/DCA-04: OANDA reduce-only exits send positionFill REDUCE_ONLY and reject bad side/type', async () => {
    const originalFetch = global.fetch;
    const calls = [];
    global.fetch = async (url, options) => {
        calls.push({ url: String(url), method: options?.method, body: options?.body ? JSON.parse(options.body) : null });
        return {
            ok: true, status: 200,
            text: async () => JSON.stringify({
                lastTransactionID: '2',
                orderCreateTransaction: { id: '1', type: 'LIMIT_ORDER', units: '1000', price: '1.0750', time: '2026-12-30T10:00:00Z' },
                orderFillTransaction: { id: '2', orderID: '1', instrument: 'EUR_USD', units: '1000', price: '1.0750', time: '2026-12-30T10:00:00Z', tradeOpened: { tradeID: '2', units: '1000', price: '1.0750' } },
            }),
        };
    };
    const store = { practice: false, apiToken: 'test-token-not-real', accountId: '001-001-0000000-001' };
    try {
        const market = await oanda.placeOrder(store, { symbol: 'EUR_USD', side: 'buy', type: 'MARKET', units: 1000, reduceOnly: true });
        assert.equal(market.status, 'FILLED');
        assert.equal(calls[0].body.order.positionFill, 'REDUCE_ONLY');
        assert.equal(calls[0].body.order.units, '1000');

        await oanda.placeOrder(store, { symbol: 'EUR_USD', side: 'sell', type: 'LIMIT', units: 1000, price: 1.075, reduceOnly: true });
        assert.equal(calls[1].body.order.positionFill, 'REDUCE_ONLY');
        assert.equal(calls[1].body.order.units, '-1000');

        await oanda.placeOrder(store, { symbol: 'EUR_USD', side: 'sell', type: 'LIMIT', units: 1000, price: 1.075 });
        assert.equal(calls[2].body.order.positionFill, 'DEFAULT');

        await assert.rejects(() => oanda.placeOrder(store, { symbol: 'EUR_USD', side: 'biy', type: 'MARKET', units: 1000 }), /Unknown OANDA order side/);
        await assert.rejects(() => oanda.placeOrder(store, { symbol: 'EUR_USD', side: 'buy', type: 'MARKTE', units: 1000 }), /Unknown OANDA order type/);
        assert.equal(calls.length, 3, 'invalid side/type must not send any HTTP request');
    } finally { global.fetch = originalFetch; }
});

test('BOT-42/BOT-43/SYS-32: OANDA instrument lookup, fractional units and contract size', async () => {
    const originalRaw = oanda.getRawInstruments;
    const originalFetch = global.fetch;
    // OANDA returns a plain ARRAY of instruments.
    oanda.getRawInstruments = async () => ([
        { name: 'XAU_USD', displayPrecision: 2, minimumTradeSize: '1', tradeUnitsPrecision: 1 },
        { name: 'EUR_USD', displayPrecision: 5, minimumTradeSize: '1', tradeUnitsPrecision: 0 },
    ]);
    const store = { practice: false, apiToken: 'test-token-not-real', accountId: '001-001-0000000-001' };
    const sent = [];
    global.fetch = async (url, options) => {
        sent.push({ url: String(url), body: options?.body ? JSON.parse(options.body) : null });
        return { ok: true, status: 200, text: async () => JSON.stringify({
            lastTransactionID: '2', orderCreateTransaction: { id: '1', type: 'LIMIT_ORDER', units: '1.5', price: '3569.50', time: '2026-12-30T10:00:00Z' },
        }) };
    };
    try {
        const broker = brokerLib.__test.makeOandaBroker(store);
        const xauFilters = await broker.getFilters('XAU_USD');
        assert.equal(xauFilters.displayPrecision, undefined);
        assert.equal(xauFilters.tickSize, 0.01, 'XAU tick must come from the instrument (2dp), not a regex fallback');
        assert.equal(xauFilters.stepSize, 0.1, 'XAU tradeUnitsPrecision=1 → 0.1 unit step');
        // 1.56 units rounds DOWN to 1.5 (not up to 2, not to 1)
        await broker.placeLimit({ symbol: 'XAU_USD', side: 'buy', price: 3569.5, quantity: 1.56, reduceOnly: false });
        assert.equal(sent[0].body.order.units, '1.5');
        assert.equal(sent[0].body.order.price, '3569.50', 'XAU price must be formatted at 2 decimals');
        // 0.4 on a whole-unit instrument floors to zero and is rejected explicitly
        await assert.rejects(() => broker.placeMarket({ symbol: 'EUR_USD', side: 'buy', quantity: 0.4 }), /rounds down to zero/);
        assert.equal(sent.length, 1, 'rejected size must not reach OANDA');
    } finally { oanda.getRawInstruments = originalRaw; global.fetch = originalFetch; }

    const xauSeed = { contractSize: 100, spreadPips: 25 };
    const xagSeed = { contractSize: 5000 };
    assert.equal(oanda.normalizeOandaInstrument({ name: 'XAU_USD', displayPrecision: 2 }, xauSeed).contractSize, 100);
    assert.equal(oanda.normalizeOandaInstrument({ name: 'XAG_USD', displayPrecision: 3 }, xagSeed).contractSize, 5000);
    assert.equal(oanda.normalizeOandaInstrument({ name: 'EUR_USD', displayPrecision: 5 }, null).contractSize, 100000);
});

test('BOT-45/DCA-04/BOT-44: demo reduce-only cannot open/flip, and concurrent wallet calls serialize', async () => {
    const fake = installFakeDemoModels();
    const originalPrice = demoBroker.getPrice;
    const originalFilters = binanceApi.getExchangeFilters;
    demoBroker.getPrice = async () => 100;
    binanceApi.getExchangeFilters = async () => ({ stepSize: 0.001, tickSize: 0.01, minQty: 0.001, minNotional: 0 });
    try {
        const broker = brokerLib.__test.makeDemoDcaBroker('user-lock-1');
        // Open a long position, then a reduce-only BUY must be rejected (would add to the long).
        await broker.placeMarket({ symbol: 'BTCUSDT', side: 'buy', quantity: 0.01 });
        await assert.rejects(() => broker.placeMarket({ symbol: 'BTCUSDT', side: 'buy', quantity: 0.01, reduceOnly: true }), /increase or flip/);
        await assert.rejects(() => broker.placeLimit({ symbol: 'BTCUSDT', side: 'buy', price: 99, quantity: 0.01, reduceOnly: true }), /increase or flip/);
        await assert.rejects(() => broker.placeStopMarket({ symbol: 'BTCUSDT', side: 'buy', stopPrice: 99, quantity: 0.01 }), /increase or flip/);
        // Correct-side reduce-only closes (part of) the long.
        await broker.placeMarket({ symbol: 'BTCUSDT', side: 'sell', quantity: 0.005, reduceOnly: true });
        const pos = await broker.getPosition('BTCUSDT');
        assert.ok(Math.abs(pos.size - 0.005) < 1e-9, `expected 0.005 long left, got ${pos.size}`);
        // A reduce-only exit on a flat symbol is rejected, never opens a new short.
        await broker.placeMarket({ symbol: 'BTCUSDT', side: 'sell', quantity: 0.005, reduceOnly: true });
        await assert.rejects(() => broker.placeMarket({ symbol: 'BTCUSDT', side: 'sell', quantity: 0.005, reduceOnly: true }), /No open Scanr Demo position/);
        await assert.rejects(() => broker.placeStopMarket({ symbol: 'BTCUSDT', side: 'sell', stopPrice: 101, quantity: 0.005 }), /No open Scanr Demo position/);

        // Concurrency: 25 parallel market orders on a fresh user must all be applied
        // (no lost wallet updates, no negative cash).
        const b2 = brokerLib.__test.makeDemoDcaBroker('user-lock-2');
        const price = 100;
        const n = 25;
        await Promise.all(Array.from({ length: n }, () => b2.placeMarket({ symbol: 'BTCUSDT', side: 'buy', quantity: 0.01 })));
        const p2 = await b2.getPosition('BTCUSDT');
        const bal = await b2.getBalance();
        assert.ok(Math.abs(p2.size - n * 0.01) < 1e-9, `expected ${n * 0.01} BTC, got ${p2.size}`);
        // DCA-45: market buy fills at mark+1bp slippage = 100.01; fee per
        // fill = 0.01*100.01*0.001 = 0.0010001 → total 0.0250025.
        assert.ok(Math.abs(bal - (10000 - n * 0.0010001)) < 1e-6, `wallet lost updates: balance ${bal}`);
        assert.ok(price > 0);
    } finally {
        demoBroker.getPrice = originalPrice;
        binanceApi.getExchangeFilters = originalFilters;
        fake.restore();
    }
});

test('BOT-56/DCA-05: OANDA fill lookup has no 30-minute cliff, walks every page, and never calls an unknown order "missing"', async () => {
    const originalFetch = global.fetch;
    const originalRaw = oanda.getRawInstruments;
    oanda.getRawInstruments = async () => ([{ name: 'EUR_USD', displayPrecision: 5, minimumTradeSize: '1', tradeUnitsPrecision: 0 }]);
    const urls = [];
    global.fetch = async (url) => {
        const u = String(url); urls.push(u);
        const json = (status, body) => ({ ok: status < 400, status, text: async () => JSON.stringify(body) });
        if (u.includes('/orders/555')) return json(404, { errorMessage: 'The order does not exist' });
        if (u.includes('/orders/777')) return json(404, { errorMessage: 'The order does not exist' });
        if (u.includes('/orders/888')) return json(404, { errorMessage: 'The order does not exist' });
        if (u.includes('page=2')) {
            // The fill lives on the SECOND page, hours later — first page has rows too.
            return json(200, { transactions: [{ type: 'ORDER_FILL', orderID: '555', units: '1000', price: '1.08000', time: '2026-12-30T08:00:00Z' }] });
        }
        if (u.includes('type=ORDER_FILL')) return json(200, { transactions: [{ type: 'ORDER_FILL', orderID: '999', units: '10', price: '1.07', time: '2026-12-30T07:00:00Z' }], pages: ['https://api-fxtrade.oanda.com/v3/accounts/a/transactions?page=2'] });
        if (u.includes('type=ORDER_CANCEL')) return json(200, { transactions: [{ type: 'ORDER_CANCEL', orderID: '777', reason: 'CANCELLED', time: '2026-12-30T08:00:00Z' }] });
        return json(200, { transactions: [] });
    };
    const store = { practice: false, apiToken: 'test-token-not-real', accountId: '001-001-0000000-001' };
    try {
        const broker = brokerLib.__test.makeOandaBroker(store);
        const filled = await broker.getOrder('EUR_USD', '555');
        assert.equal(filled.status, 'FILLED');
        assert.equal(filled.executedQty, 1000);
        assert.equal(filled.avgPrice, 1.08);
        // No 30-minute lower bound: the window starts from 2010 (full history).
        const firstTx = urls.find((u) => u.includes('/transactions'));
        assert.ok(firstTx && /from=2010-01-01/.test(decodeURIComponent(firstTx)), `expected full-history from date, got ${firstTx}`);
        assert.ok(urls.some((u) => u.includes('page=2')), 'second/next transaction page must be read even when page 1 has rows');

        const cancelled = await broker.getOrder('EUR_USD', '777');
        assert.equal(cancelled.status, 'CANCELED');
        assert.equal(cancelled.executedQty, 0);

        // Flat-out unknown: neither pending, filled nor cancelled anywhere. Must NOT look like "order not found".
        await assert.rejects(() => broker.getOrder('EUR_USD', '888'), (err) => {
            assert.match(err.message, /could not confirm/i);
            assert.equal(binanceMissing(err), false);
            return true;
        });
    } finally { global.fetch = originalFetch; oanda.getRawInstruments = originalRaw; }
    function binanceMissing(error) {
        const msg = String(error?.message || error || '');
        const code = Number(error?.code);
        if (code === -2013) return true;
        if (Number(error?.status) === 404) return true;
        return /order (was )?not found|order does not exist|unknown order|no such order|does not exist/i.test(msg);
    }
});

test('BOT-02/GRID-03: Binance futures retry with the same clientOrderId adopts the existing order (timeout then duplicate)', async () => {
    const originalFetch = global.fetch;
    const originalFilters = binanceApi.getExchangeFilters;
    binanceApi.getExchangeFilters = async () => ({ stepSize: 0.001, tickSize: 0.01 });
    const serverOrders = new Map();
    let posts = 0; let failFirstPost = true;
    let nextId = 7001;
    global.fetch = async (url, options = {}) => {
        const u = new URL(String(url));
        const method = String(options.method || 'GET').toUpperCase();
        const json = (status, body) => ({ ok: status < 400, status, text: async () => JSON.stringify(body) });
        if (u.pathname === '/fapi/v1/time') return json(200, { serverTime: Date.now() });
        if (u.pathname === '/fapi/v1/positionSide/dual') return json(200, { dualSidePosition: false });
        if (method === 'POST' && u.pathname === '/fapi/v1/order') {
            posts += 1;
            const cid = u.searchParams.get('newClientOrderId');
            assert.equal(cid, 'grid-bot-1-L5-buy');
            if (serverOrders.has(cid)) return json(400, { code: -4116, msg: 'ClientOrderId is duplicate.' });
            const order = { orderId: nextId++, clientOrderId: cid, symbol: u.searchParams.get('symbol'), side: u.searchParams.get('side'), type: u.searchParams.get('type'), status: 'NEW', price: u.searchParams.get('price'), origQty: u.searchParams.get('quantity'), executedQty: '0', avgPrice: '0', updateTime: '1' };
            serverOrders.set(cid, order);
            if (failFirstPost) { failFirstPost = false; throw new Error('socket hang up after exchange accepted the order'); }
            return json(200, order);
        }
        if (method === 'GET' && u.pathname === '/fapi/v1/order') {
            const cid = u.searchParams.get('origClientOrderId');
            if (cid) { const o = serverOrders.get(cid); return o ? json(200, o) : json(400, { code: -2013, msg: 'Order does not exist.' }); }
            return json(200, {});
        }
        return json(200, {});
    };
    try {
        const broker = brokerLib.__test.makeBinanceBroker({ apiKey: 'k'.repeat(24), apiSecret: 's'.repeat(24) });
        await assert.rejects(() => broker.placeLimit({ symbol: 'BTCUSDT', side: 'buy', price: 100, quantity: 0.01, clientOrderId: 'grid-bot-1-L5-buy' }), /socket hang up/);
        const adopted = await broker.placeLimit({ symbol: 'BTCUSDT', side: 'buy', price: 100, quantity: 0.01, clientOrderId: 'grid-bot-1-L5-buy' });
        assert.equal(adopted.orderId, '7001');
        assert.equal(adopted.status, 'OPEN');
        assert.equal(serverOrders.size, 1, 'exactly one exchange order exists');
        assert.equal(posts, 2, 'retry hit duplicate rejection and adopted; no third placement');
        const byCid = await broker.getOrderByClientId('BTCUSDT', 'grid-bot-1-L5-buy');
        assert.equal(byCid.orderId, '7001');
        assert.equal(await broker.getOrderByClientId('BTCUSDT', 'no-such-order'), null);
    } finally { global.fetch = originalFetch; binanceApi.getExchangeFilters = originalFilters; }
});

test('BOT-02/DCA-06: paper brokers treat the same clientOrderId as the same order (no duplicate fill or double reserve)', async () => {
    const fake = installFakeDemoModels();
    const originalPrice = demoBroker.getPrice;
    const originalFilters = binanceApi.getExchangeFilters;
    demoBroker.getPrice = async () => 100;
    binanceApi.getExchangeFilters = async () => ({ stepSize: 0.001, tickSize: 0.01, minQty: 0.001, minNotional: 0 });
    try {
        // Leverage/dca paper wallet: repeated market order = one fill.
        const b = brokerLib.__test.makeDemoDcaBroker('user-cid-1');
        const first = await b.placeMarket({ symbol: 'BTCUSDT', side: 'buy', quantity: 0.01, clientOrderId: 'dca-deal1-base' });
        const second = await b.placeMarket({ symbol: 'BTCUSDT', side: 'buy', quantity: 0.01, clientOrderId: 'dca-deal1-base' });
        assert.equal(second.orderId, first.orderId);
        const pos = await b.getPosition('BTCUSDT');
        assert.ok(Math.abs(pos.size - 0.01) < 1e-9, `duplicate fill happened: ${pos.size}`);
        // Repeated limit order = one resting order, one margin reservation.
        const lim1 = await b.placeLimit({ symbol: 'ETHUSDT', side: 'buy', price: 90, quantity: 0.1, clientOrderId: 'dca-deal1-s1' });
        const lim2 = await b.placeLimit({ symbol: 'ETHUSDT', side: 'buy', price: 90, quantity: 0.1, clientOrderId: 'dca-deal1-s1' });
        assert.equal(lim2.orderId, lim1.orderId);
        const open = await b.getOpenOrders('ETHUSDT');
        assert.equal(open.length, 1);
        // Spot paper wallet: retry of the same client ID returns the same order and locks funds once.
        const s = brokerLib.__test.makeDemoSpotBroker('user-cid-2');
        const l1 = await s.placeLimit({ symbol: 'BTCUSDT', side: 'buy', price: 90, quantity: 1, clientOrderId: 'spot-grid-1-L3-buy' });
        const l2 = await s.placeLimit({ symbol: 'BTCUSDT', side: 'buy', price: 90, quantity: 1, clientOrderId: 'spot-grid-1-L3-buy' });
        assert.equal(l2.orderId, l1.orderId);
        assert.ok(Math.abs((await s.getBalance()) - 9910) < 1e-6, 'quote must be locked once (10000 - 90)');
        assert.equal((await s.getOpenOrders('BTCUSDT')).length, 1);
    } finally {
        demoBroker.getPrice = originalPrice;
        binanceApi.getExchangeFilters = originalFilters;
        fake.restore();
    }
});

test('BOT-46: demo spot fill vs cancel settles the wallet exactly once', async () => {
    const fake = installFakeDemoModels();
    const originalPrice = demoBroker.getPrice;
    const originalFilters = binanceApi.getExchangeFilters;
    const originalSpotFilters = binanceApi.getExchangeFilters;
    demoBroker.getPrice = async () => 100;
    binanceApi.getExchangeFilters = async () => ({ stepSize: 0.001, tickSize: 0.01, minQty: 0.001, minNotional: 0 });
    try {
        const broker = brokerLib.__test.makeDemoSpotBroker('user-spot-1');
        const placed = await broker.placeLimit({ symbol: 'BTCUSDT', side: 'buy', price: 100, quantity: 1 });
        const balBefore = await broker.getBalance();
        assert.ok(Math.abs(balBefore - 9900) < 1e-6, 'buy limit locks 100 quote');
        // Fill the order by checking it at a market price at/below the limit.
        const res = await Promise.allSettled([broker.getOrder('BTCUSDT', placed.orderId), broker.cancelOrder('BTCUSDT', placed.orderId)]);
        assert.ok(res[0].status === 'fulfilled');
        const open = await broker.getOpenOrders('BTCUSDT');
        assert.equal(open.length, 0, 'order must end in exactly one terminal state');
        const quote = await broker.getQuoteBalance();
        const base = await broker.getBaseBalance('BTC');
        // Either filled (BTC credited, quote 9900) or cancelled (quote refunded to 10000, no BTC) — never both or a double credit.
        const filled = base > 0.99 && Math.abs(quote - 9900) < 1e-6;
        const cancelled = base === 0 && Math.abs(quote - 10000) < 1e-6;
        assert.ok(filled || cancelled, `inconsistent settlement: quote=${quote} base=${base}`);
    } finally {
        demoBroker.getPrice = originalPrice;
        binanceApi.getExchangeFilters = originalFilters || originalSpotFilters;
        fake.restore();
    }
});
