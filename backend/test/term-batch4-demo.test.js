'use strict';

// Batch 4 TERM demo: TERM-22 costs/gap fills, TERM-23 trigger ordering,
// TERM-24 margin reservation + rejected record, TERM-25 spot inventory /
// netting / manual close scope, TERM-26 strict close parsing + price outage,
// TERM-27 forex conversion, TERM-28 compensation rollback.

const test = require('node:test');
const assert = require('node:assert/strict');
const models = require('../models');
const demo = require('../demo_broker');
const notifications = require('../notifications');

function chain(value) {
    const p = Promise.resolve(value);
    p.lean = () => p;
    p.sort = () => p;
    p.limit = () => p;
    p.select = () => p;
    return p;
}

function matches(doc, q) {
    for (const [k, v] of Object.entries(q || {})) {
        if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date)) {
            if (v.$ne !== undefined && doc[k] === v.$ne) return false;
            if (v.$in !== undefined && !v.$in.includes(doc[k])) return false;
            if (v.$gte !== undefined && !(doc[k] >= v.$gte)) return false;
            continue;
        }
        if (String(doc[k]) !== String(v)) return false;
    }
    return true;
}

function install({ balance = 10000, positions = [], orders = [] } = {}) {
    const state = {
        account: { userId: 'u1', balance, startingBalance: 10000, orderSeq: 0 },
        positions: positions.map((p, i) => ({
            _id: `pos-${i + 1}`, userId: 'u1', assetClass: 'crypto', market: 'futures',
            qty: 1, leverage: 1, margin: 0, marginRate: 0, quoteToAccountRate: 1,
            sl: 0, tp: 0, source: 'terminal', openedAt: new Date(), ...p,
        })),
        orders: orders.map((o, i) => ({
            _id: `ord-${i + 1}`, userId: 'u1', assetClass: 'crypto', market: 'futures',
            status: 'open', source: 'terminal', leverage: 1, sl: 0, tp: 0, createdAt: new Date(), ...o,
        })),
        trades: [],
        seq: 100,
    };
    const orig = {};
    const save = (obj, key) => { orig[`${obj.modelName || ''}.${key}`] = obj[key]; };
    for (const m of [models.DemoAccount, models.DemoPosition, models.DemoOrder, models.DemoTrade, models.IdempotencyKey]) {
        for (const k of ['findOne', 'find', 'create', 'updateOne', 'findOneAndUpdate', 'findOneAndDelete', 'exists', 'deleteMany', 'distinct']) save(m, k);
    }
    orig.notify = notifications.notifyTrade;
    const sent = [];
    notifications.notifyTrade = async (userId, payload) => { sent.push(payload); return null; };

    models.DemoAccount.findOne = (q) => chain(matches(state.account, q) ? { ...state.account } : null);
    models.DemoAccount.exists = async () => ({ _id: 'acc' });
    models.DemoAccount.findOneAndUpdate = async (q, upd) => {
        state.account.orderSeq += upd?.$inc?.orderSeq || 0;
        return { ...state.account };
    };
    models.DemoAccount.updateOne = async (q, upd) => {
        state.account.balance += upd?.$inc?.balance || 0;
        return { acknowledged: true };
    };
    const crud = (list) => ({
        find: (q = {}) => chain(list.filter((d) => matches(d, q)).map((d) => ({ ...d }))),
        findOne: (q = {}) => chain(list.find((d) => matches(d, q)) ? { ...list.find((d) => matches(d, q)) } : null),
        create: async (doc) => {
            const created = { _id: doc._id || `doc-${state.seq++}`, ...doc };
            list.push(created);
            return { ...created, toObject: () => ({ ...created }) };
        },
        findOneAndDelete: async (q) => {
            const idx = list.findIndex((d) => matches(d, q));
            return idx < 0 ? null : { ...list.splice(idx, 1)[0] };
        },
        findOneAndUpdate: async (q, upd) => {
            const doc = list.find((d) => matches(d, q));
            if (!doc) return null;
            Object.assign(doc, upd?.$set || {});
            return { ...doc };
        },
        updateOne: async (q, upd) => {
            const doc = list.find((d) => matches(d, q));
            if (doc) Object.assign(doc, upd?.$set || {});
            return { acknowledged: true };
        },
        updateMany: async (q, upd) => {
            for (const doc of list.filter((d) => matches(d, q))) Object.assign(doc, upd?.$set || {});
            return { acknowledged: true };
        },
        deleteMany: async () => { list.length = 0; return {}; },
        distinct: async () => ['u1'],
    });
    Object.assign(models.DemoPosition, crud(state.positions));
    Object.assign(models.DemoOrder, crud(state.orders));
    Object.assign(models.DemoTrade, crud(state.trades));
    const idem = new Map();
    models.IdempotencyKey.create = async (doc) => {
        const k = `${doc.userId}:${doc.scope}:${doc.key}`;
        if (idem.has(k)) { const e = new Error('dup'); e.code = 11000; throw e; }
        const rec = { _id: k, ...doc };
        idem.set(k, rec);
        return rec;
    };
    models.IdempotencyKey.findOne = (q) => chain(idem.get(`${q.userId}:${q.scope}:${q.key}`) || null);
    models.IdempotencyKey.updateOne = async (q, upd) => {
        const rec = idem.get(q._id);
        if (rec) Object.assign(rec, upd.$set);
        return {};
    };

    return {
        state, sent,
        setMark(symbol, price, assetClass = 'crypto') {
            demo._internal._priceCache.set(demo._internal.priceKey(assetClass, symbol), { at: Date.now(), price });
        },
        restore() {
            for (const m of [models.DemoAccount, models.DemoPosition, models.DemoOrder, models.DemoTrade, models.IdempotencyKey]) {
                for (const k of ['findOne', 'find', 'create', 'updateOne', 'findOneAndUpdate', 'findOneAndDelete', 'exists', 'deleteMany', 'distinct', 'updateMany']) {
                    if (orig[`${m.modelName || ''}.${k}`]) m[k] = orig[`${m.modelName || ''}.${k}`];
                }
            }
            notifications.notifyTrade = orig.notify;
            demo._internal._priceCache.clear();
        },
    };
}

test('TERM-22: market fill crosses spread+slippage and pays commission; funding accrues per 8h', async () => {
    const h = install();
    h.setMark('BTCUSDT', 100);
    try {
        const out = await demo.placeOrder('u1', { symbol: 'BTCUSDT', side: 'Buy', orderType: 'Market', qty: 10, leverage: 10 });
        // mark 100 + half-spread 0.01 + slippage 0.01 = 100.02; fee 4bp of 1000.2 = 0.40008
        assert.ok(Math.abs(out.price - 100.02) < 1e-9, `fill ${out.price}`);
        assert.ok(Math.abs(out.fee - 0.40008) < 1e-9);
        assert.ok(Math.abs(h.state.account.balance - (10000 - 0.40008)) < 1e-9);
        const funding = demo._internal.fundingAccrued(
            { assetClass: 'crypto', market: 'futures', side: 'Buy', entryPrice: 100, qty: 10, openedAt: new Date(Date.now() - 17 * 3600e3) },
        );
        assert.ok(Math.abs(funding - 0.2) < 1e-9, '2 periods x 1bp x 1000 notional, long pays');
        const shortFunding = demo._internal.fundingAccrued(
            { assetClass: 'crypto', market: 'futures', side: 'Sell', entryPrice: 100, qty: 10, openedAt: new Date(Date.now() - 17 * 3600e3) },
        );
        assert.ok(Math.abs(shortFunding + 0.2) < 1e-9, 'short receives');
    } finally { h.restore(); }
});

test('TERM-23: marketable limit fills immediately; resting limit reserves margin (TERM-24)', async () => {
    const h = install();
    h.setMark('BTCUSDT', 100);
    try {
        const filled = await demo.placeOrder('u1', { symbol: 'BTCUSDT', side: 'Buy', orderType: 'Limit', qty: 1, price: 101, leverage: 1 });
        assert.equal(filled.order.status, 'FILLED');
        assert.equal(filled.price, 100, 'limit-or-better: fills at mark, not the 101 limit');
        h.setMark('ETHUSDT', 60);
        const resting = await demo.placeOrder('u1', { symbol: 'ETHUSDT', side: 'Buy', orderType: 'Limit', qty: 10, price: 50, leverage: 1 });
        assert.equal(resting.order.status, 'PENDING');
        assert.equal(resting.reservedMargin, 500);
        const summary = await demo.accountSummary('u1');
        assert.equal(summary.reservedMargin, 500);
        // Available = equity - position margin (100) - reserved (500), less fees.
        assert.ok(summary.marginAvailable < 9400 && summary.marginAvailable > 9300, `available ${summary.marginAvailable}`);
        // A second order cannot reuse the reserved cash.
        h.setMark('SOLUSDT', 1000);
        await assert.rejects(
            () => demo.placeOrder('u1', { symbol: 'SOLUSDT', side: 'Buy', orderType: 'Market', qty: 9.5, leverage: 1 }),
            /Insufficient demo margin/,
        );
    } finally { h.restore(); }
});

test('TERM-23/24: limit fill evaluates SL in same pass; insufficient-margin fill is rejected, not deleted', async () => {
    const h = install({
        orders: [
            { orderId: 'DM-1', symbol: 'BTCUSDT', side: 'Buy', price: 100, qty: 1, leverage: 10, sl: 99 },
            { orderId: 'DM-2', symbol: 'ETHUSDT', side: 'Buy', price: 50, qty: 1000, leverage: 1, reservedMargin: 9000 },
        ],
    });
    h.setMark('BTCUSDT', 98); // crossed limit AND stop
    h.setMark('ETHUSDT', 49);
    try {
        await demo.status('u1');
        assert.equal(h.state.positions.length, 0, 'filled then stopped out in same pass');
        assert.equal(h.state.trades.length, 1);
        assert.equal(h.state.trades[0].closeReason, 'sl');
        const rejected = h.state.orders.find((o) => o.orderId === 'DM-2');
        assert.equal(rejected.status, 'rejected');
        assert.equal(rejected.rejectReason, 'insufficient_margin');
        assert.ok(h.sent.some((n) => /rejected/.test(n.title)), 'user notified');
        const listed = await demo.listOrders('u1');
        assert.ok(listed.some((o) => o.orderStatus === 'REJECTED' && o.rejectReason === 'insufficient_margin'));
    } finally { h.restore(); }
});

test('TERM-25: spot sell needs holdings and nets FIFO; manual close does not touch bot positions', async () => {
    const h = install({
        positions: [
            { symbol: 'BTCUSDT', market: 'spot', side: 'Buy', qty: 2, entryPrice: 90, margin: 180 },
            { symbol: 'BTCUSDT', market: 'futures', side: 'Buy', qty: 5, entryPrice: 90, margin: 45, leverage: 10, source: 'bot', botTradeId: 'bt-1' },
        ],
    });
    h.setMark('BTCUSDT', 100);
    try {
        await assert.rejects(
            () => demo.placeOrder('u1', { symbol: 'BTCUSDT', side: 'Sell', orderType: 'Market', qty: 3, market: 'spot' }),
            /exceeds your holdings/,
        );
        const sold = await demo.placeOrder('u1', { symbol: 'BTCUSDT', side: 'Sell', orderType: 'Market', qty: 2, market: 'spot' });
        assert.ok(sold.pnl > 0);
        assert.equal(h.state.positions.filter((p) => p.market === 'spot').length, 0, 'no spot short created');
        // Manual close-all on futures side must not close the bot position.
        await assert.rejects(
            () => demo.closePosition('u1', { symbol: 'BTCUSDT', side: 'Buy', units: 'ALL' }),
            /No open manual demo position/,
        );
        assert.equal(h.state.positions.length, 1, 'bot position untouched');
        const botClose = await demo.closePosition('u1', { symbol: 'BTCUSDT', side: 'Buy', units: 'ALL', botTradeId: 'bt-1' });
        assert.equal(botClose.qty, 5);
    } finally { h.restore(); }
});

test('TERM-25: manual add-on nets into one leg with weighted entry', async () => {
    const h = install();
    h.setMark('BTCUSDT', 100);
    try {
        await demo.placeOrder('u1', { symbol: 'BTCUSDT', side: 'Buy', orderType: 'Market', qty: 1, leverage: 10 });
        h.setMark('BTCUSDT', 110);
        const second = await demo.placeOrder('u1', { symbol: 'BTCUSDT', side: 'Buy', orderType: 'Market', qty: 1, leverage: 10 });
        assert.equal(second.netted, true);
        assert.equal(h.state.positions.length, 1);
        assert.equal(h.state.positions[0].qty, 2);
        // (100.02 + 110.022) / 2
        assert.ok(Math.abs(h.state.positions[0].entryPrice - 105.021) < 1e-9);
    } finally { h.restore(); }
});

test('TERM-26: strict close units, over-close rejects, price outage fails retryably', async () => {
    const h = install({
        positions: [{ symbol: 'BTCUSDT', side: 'Buy', qty: 2, entryPrice: 90, margin: 18, leverage: 10 }],
    });
    h.setMark('BTCUSDT', 100);
    try {
        await assert.rejects(() => demo.closePosition('u1', { symbol: 'BTCUSDT', side: 'LONG', units: -1 }), /positive number/);
        await assert.rejects(() => demo.closePosition('u1', { symbol: 'BTCUSDT', side: 'Buy', units: 'all please' }), /positive number/);
        await assert.rejects(() => demo.closePosition('u1', { symbol: 'BTCUSDT', side: 'Buy', units: 3 }), /exceeds the open/);
        assert.equal(h.state.positions.length, 1, 'nothing closed by invalid requests');
        // Price outage: clear cache and make the feed fail.
        demo._internal._priceCache.clear();
        const binance = require('../binance');
        const origPublic = binance.publicRequest;
        binance.publicRequest = async () => { throw new Error('feed down'); };
        try {
            await assert.rejects(() => demo.closePosition('u1', { symbol: 'BTCUSDT', side: 'Buy', units: 'ALL' }), /No live market price/);
        } finally { binance.publicRequest = origPublic; }
        assert.equal(h.state.positions.length, 1, 'position survives outage, not closed at entry');
        h.setMark('BTCUSDT', 100);
        const closed = await demo.closePosition('u1', { symbol: 'BTCUSDT', side: 'long', units: 1 });
        assert.equal(closed.qty, 1);
        assert.equal(h.state.positions[0].qty, 1, 'partial close leaves remainder');
    } finally { h.restore(); }
});

test('TERM-07: demo duplicate submission replays one position', async () => {
    const h = install();
    h.setMark('BTCUSDT', 100);
    try {
        const body = { symbol: 'BTCUSDT', side: 'Buy', orderType: 'Market', qty: 1, leverage: 10, idempotencyKey: 'demo-intent-1234' };
        const first = await demo.placeOrder('u1', body);
        const second = await demo.placeOrder('u1', body);
        assert.equal(second.duplicate, true);
        assert.equal(second.orderId, first.orderId);
        assert.equal(h.state.positions.length, 1);
    } finally { h.restore(); }
});

test('TERM-28: trade-record failure restores the position (compensation)', async () => {
    const h = install({
        positions: [{ symbol: 'BTCUSDT', side: 'Buy', qty: 1, entryPrice: 90, margin: 9, leverage: 10 }],
    });
    h.setMark('BTCUSDT', 100);
    const origCreate = models.DemoTrade.create;
    models.DemoTrade.create = async () => { throw new Error('db write failed'); };
    try {
        await assert.rejects(() => demo.closePosition('u1', { symbol: 'BTCUSDT', side: 'Buy', units: 'ALL' }), /db write failed/);
        assert.equal(h.state.positions.length, 1, 'position restored after failure');
        assert.equal(h.state.account.balance, 10000, 'balance untouched');
    } finally {
        models.DemoTrade.create = origCreate;
        h.restore();
    }
});

test('TERM-27: unknown forex instrument rejects instead of inventing metadata', async () => {
    const h = install();
    h.setMark('ZZZ_QQQ', 1.5, 'forex');
    const instruments = require('../instruments');
    const origGet = instruments.getInstrument;
    instruments.getInstrument = async () => null;
    try {
        await assert.rejects(
            () => demo.placeOrder('u1', { symbol: 'ZZZ_QQQ', side: 'Buy', orderType: 'Market', qty: 1000, assetClass: 'forex' }),
            /Unknown forex instrument|No live market price/,
        );
        assert.equal(h.state.positions.length, 0);
    } finally { instruments.getInstrument = origGet; h.restore(); }
});
