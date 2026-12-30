'use strict';

// TERM-01: resting Binance limit entries attach SL/TP only for filled quantity,
// and later fills of the same order are topped up (or the new fill is closed).
const test = require('node:test');
const assert = require('node:assert/strict');
const models = require('../models');
const binanceApi = require('../binance');
const lp = require('../utils/limitProtection');

function chain(value) {
    const p = Promise.resolve(value);
    p.sort = () => p;
    p.limit = () => p;
    p.lean = () => p;
    return p;
}

function installRecords(initial = []) {
    const state = { records: initial.map((r) => ({ ...r })) };
    const orig = {
        find: models.PendingProtection.find,
        findOneAndUpdate: models.PendingProtection.findOneAndUpdate,
        updateOne: models.PendingProtection.updateOne,
    };
    models.PendingProtection.find = (q = {}) => chain(state.records.filter((r) => (
        (!q.userId || r.userId === q.userId) && (!q.status || r.status === q.status)
    )).map((r) => ({ ...r })));
    models.PendingProtection.findOneAndUpdate = async (filter, update) => {
        let rec = state.records.find((r) => r.userId === filter.userId && r.orderId === filter.orderId);
        if (!rec) {
            rec = { _id: `rec-${state.records.length + 1}` };
            Object.assign(rec, update.$setOnInsert || {});
            state.records.push(rec);
        }
        Object.assign(rec, update.$set || {});
        return { ...rec };
    };
    models.PendingProtection.updateOne = async (filter, update) => {
        const rec = state.records.find((r) => r._id === filter._id);
        if (rec) Object.assign(rec, update.$set || {});
        return { acknowledged: true };
    };
    return {
        state,
        restore() {
            models.PendingProtection.find = orig.find;
            models.PendingProtection.findOneAndUpdate = orig.findOneAndUpdate;
            models.PendingProtection.updateOne = orig.updateOne;
        },
    };
}

function makeCtx(orderFor) {
    const calls = [];
    let failProtection = false;
    let failClose = false;
    const ops = {
        placeProtection: async (ctx, position, { sl, tp }) => {
            calls.push({ fn: 'placeProtection', position, sl, tp });
            if (failProtection) throw new Error('Order would immediately trigger.');
            return [{ leg: 'SL', algoId: '1' }, { leg: 'TP', algoId: '2' }];
        },
        closePositionScoped: async (ctx, args) => {
            calls.push({ fn: 'closePositionScoped', args });
            if (failClose) throw new Error('Close rejected by venue.');
            return { executedQty: args.quantity };
        },
    };
    const ctx = {
        request: async (method, path, params) => {
            calls.push({ fn: 'request', method, path, params });
            const o = orderFor(params.orderId);
            if (o instanceof Error) throw o;
            return o;
        },
        getFilters: async () => ({ stepSize: 0.001, tickSize: 0.1 }),
        roundDownToStep: binanceApi.roundDownToStep,
    };
    return { ctx, ops, calls, setFailProtection: (v) => { failProtection = v; }, setFailClose: (v) => { failClose = v; } };
}

const rec = (extra = {}) => ({
    _id: 'rec-1', userId: 'u-lp', orderId: 'L1', symbol: 'BTCUSDT', side: 'Buy', positionSide: 'LONG',
    sl: 95, tp: 110, orderedQty: 1, protectedQty: 0, entryRef: 100, status: 'open', lastError: '', ...extra,
});

test('TERM-01: intent for a limit entry carries already-protected qty (0 resting / filled qty on partial fill) and skips full fills', () => {
    const base = { userId: 'u', orderId: 'L1', symbol: 'BTCUSDT', side: 'Buy', positionSide: '', sl: 95, tp: 110, orderedQty: 1, entryRef: 100 };
    let intent = lp.pendingIntentForLimitEntry({ ...base, status: 'NEW', filledQty: 0 });
    assert.equal(intent.protectedQty, 0, 'resting unfilled limit has nothing protected yet');
    assert.equal(intent.sl, 95); assert.equal(intent.tp, 110);
    intent = lp.pendingIntentForLimitEntry({ ...base, status: 'PARTIALLY_FILLED', filledQty: 0.4 });
    assert.equal(intent.protectedQty, 0.4, 'initial partial fill was already protected by the order route');
    assert.equal(lp.pendingIntentForLimitEntry({ ...base, status: 'FILLED', filledQty: 1 }), null, 'fully filled → nothing pending');
    assert.equal(lp.pendingIntentForLimitEntry({ ...base, sl: 0, tp: 0, status: 'NEW' }), null, 'no SL/TP requested → nothing pending');
    assert.equal(lp.pendingIntentForLimitEntry({ ...base, status: 'NEW', filledQty: 1 }), null);
    assert.equal(lp.pendingIntentForLimitEntry({ ...base, status: 'NEW', filledQty: 0.9999999999 }), null, 'rounding dust is not a pending fill');
});

test('TERM-01: recordPendingProtection upserts the intent and never resets already-protected qty', async () => {
    const h = installRecords();
    try {
        await lp.recordPendingProtection({
            userId: 'u-lp', orderId: 'L1', symbol: 'btcusdt', side: 'Buy', positionSide: 'LONG', sl: 95, tp: 110,
            orderedQty: 1, protectedQty: 0.4, entryRef: 100,
        });
        assert.equal(h.state.records.length, 1);
        const r = h.state.records[0];
        assert.equal(r.status, 'open');
        assert.equal(r.protectedQty, 0.4);
        assert.equal(r.symbol, 'BTCUSDT');
        assert.equal(r.orderedQty, 1);
        // A second route call for the same order must not wipe protectedQty.
        h.state.records[0].protectedQty = 0.7;
        await lp.recordPendingProtection({ userId: 'u-lp', orderId: 'L1', symbol: 'BTCUSDT', side: 'Buy', sl: 95, tp: 110, orderedQty: 1, protectedQty: 0, entryRef: 100 });
        assert.equal(h.state.records.length, 1, 'upsert by user+order id');
        assert.equal(h.state.records[0].protectedQty, 0.7, 'existing protectedQty kept');
    } finally { h.restore(); }
});

test('TERM-01: unfilled limit places no protection; once it fills, protection is placed for the full filled qty and the record completes', async () => {
    const h = installRecords([rec()]);
    let order = { status: 'NEW', executedQty: '0', avgPrice: '0' };
    const { ctx, ops, calls } = makeCtx(() => order);
    try {
        let out = await lp.reconcilePendingProtections('u-lp', { apiKey: 'k' }, ctx, { ops });
        assert.equal(calls.filter((c) => c.fn === 'placeProtection').length, 0, 'no protection while the limit is resting unfilled');
        assert.equal(h.state.records[0].status, 'open');
        assert.equal(h.state.records[0].protectedQty, 0);
        assert.equal(out.checked, 1);

        // The limit fills later at 100.
        order = { status: 'FILLED', executedQty: '1', avgPrice: '100' };
        out = await lp.reconcilePendingProtections('u-lp', { apiKey: 'k' }, ctx, { ops });
        const placed = calls.filter((c) => c.fn === 'placeProtection');
        assert.equal(placed.length, 1, 'protection placed after fill confirmation');
        assert.equal(placed[0].position.symbol, 'BTCUSDT');
        assert.equal(placed[0].position.side, 'Buy');
        assert.equal(placed[0].position.positionSide, 'LONG');
        assert.equal(placed[0].position.size, 1, 'protection qty = filled qty');
        assert.equal(placed[0].position.markPrice, 100);
        assert.equal(placed[0].sl, 95);
        assert.equal(placed[0].tp, 110);
        assert.equal(out.toppedUp, 1);
        assert.equal(h.state.records[0].protectedQty, 1);
        assert.equal(h.state.records[0].status, 'done');
        assert.ok(h.state.records[0].completedAt);

        // Nothing left to do on the next sweep.
        calls.length = 0;
        out = await lp.reconcilePendingProtections('u-lp', { apiKey: 'k' }, ctx, { ops });
        assert.equal(calls.length, 0);
        assert.equal(out.checked, 0);
    } finally { h.restore(); }
});

test('TERM-01: partial fill 40% protects 40%; the later fill tops up only the remaining 60%', async () => {
    const h = installRecords([rec()]);
    let order = { status: 'PARTIALLY_FILLED', executedQty: '0.4', avgPrice: '100' };
    const { ctx, ops, calls } = makeCtx(() => order);
    try {
        await lp.reconcilePendingProtections('u-lp', { apiKey: 'k' }, ctx, { ops });
        let placed = calls.filter((c) => c.fn === 'placeProtection');
        assert.equal(placed.length, 1);
        assert.equal(placed[0].position.size, 0.4, 'protection qty = 40% filled');
        assert.equal(h.state.records[0].protectedQty, 0.4);
        assert.equal(h.state.records[0].status, 'open', 'order still resting — record stays open');

        calls.length = 0;
        order = { status: 'FILLED', executedQty: '1', avgPrice: '101' };
        await lp.reconcilePendingProtections('u-lp', { apiKey: 'k' }, ctx, { ops });
        placed = calls.filter((c) => c.fn === 'placeProtection');
        assert.equal(placed.length, 1);
        assert.equal(placed[0].position.size, 0.6, 'top-up covers only the remaining 60%');
        assert.equal(placed[0].position.markPrice, 101);
        assert.equal(h.state.records[0].protectedQty, 1);
        assert.equal(h.state.records[0].status, 'done');
    } finally { h.restore(); }
});

test('TERM-01: quantity already protected by the initial order response is not protected twice', async () => {
    const h = installRecords([rec({ protectedQty: 0.4 })]);
    let order = { status: 'PARTIALLY_FILLED', executedQty: '0.4', avgPrice: '100' };
    const { ctx, ops, calls } = makeCtx(() => order);
    try {
        await lp.reconcilePendingProtections('u-lp', { apiKey: 'k' }, ctx, { ops });
        assert.equal(calls.filter((c) => c.fn === 'placeProtection').length, 0, 'no duplicate protection for the same 40%');
        assert.equal(h.state.records[0].status, 'open');

        order = { status: 'FILLED', executedQty: '1', avgPrice: '100' };
        await lp.reconcilePendingProtections('u-lp', { apiKey: 'k' }, ctx, { ops });
        const placed = calls.filter((c) => c.fn === 'placeProtection');
        assert.equal(placed.length, 1);
        assert.equal(placed[0].position.size, 0.6);
        assert.equal(h.state.records[0].status, 'done');
    } finally { h.restore(); }
});

test('TERM-01: expired/cancelled limit completes the record — partial fill keeps its protection, zero fill places nothing', async () => {
    const h = installRecords([
        rec({ _id: 'rec-a', orderId: 'L-part', protectedQty: 0.4 }),
        rec({ _id: 'rec-b', orderId: 'L-none', protectedQty: 0 }),
    ]);
    const orders = {
        'L-part': { status: 'CANCELED', executedQty: '0.4', avgPrice: '100' },
        'L-none': { status: 'EXPIRED', executedQty: '0', avgPrice: '0' },
    };
    const { ctx, ops, calls } = makeCtx((id) => orders[id]);
    try {
        const out = await lp.reconcilePendingProtections('u-lp', { apiKey: 'k' }, ctx, { ops });
        assert.equal(calls.filter((c) => c.fn === 'placeProtection').length, 0);
        assert.equal(out.checked, 2);
        assert.equal(h.state.records.find((r) => r.orderId === 'L-part').status, 'done');
        assert.equal(h.state.records.find((r) => r.orderId === 'L-none').status, 'done');
        assert.equal(h.state.records.find((r) => r.orderId === 'L-none').protectedQty, 0);
    } finally { h.restore(); }
});

test('TERM-01: protection failure on a top-up closes only the newly filled quantity reduce-only (fail closed)', async () => {
    const h = installRecords([rec({ protectedQty: 0.4 })]);
    const { ctx, ops, calls, setFailProtection } = makeCtx(() => ({ status: 'FILLED', executedQty: '1', avgPrice: '100' }));
    setFailProtection(true);
    try {
        const out = await lp.reconcilePendingProtections('u-lp', { apiKey: 'k' }, ctx, { ops });
        const placed = calls.filter((c) => c.fn === 'placeProtection');
        assert.equal(placed.length, 1);
        assert.equal(placed[0].position.size, 0.6);
        const closes = calls.filter((c) => c.fn === 'closePositionScoped');
        assert.equal(closes.length, 1);
        assert.deepEqual(closes[0].args, { symbol: 'BTCUSDT', side: 'Buy', quantity: 0.6, cleanupProtection: false });
        assert.equal(out.closed, 1);
        assert.equal(h.state.records[0].protectedQty, 1);
        assert.equal(h.state.records[0].status, 'done');
        assert.match(h.state.records[0].lastError, /closed reduce-only/);
    } finally { h.restore(); }
});

test('TERM-01: when protection AND rollback fail the record stays open and reports the unprotected quantity', async () => {
    const h = installRecords([rec({ protectedQty: 0.4 })]);
    const { ctx, ops, setFailProtection, setFailClose } = makeCtx(() => ({ status: 'FILLED', executedQty: '1', avgPrice: '100' }));
    setFailProtection(true);
    setFailClose(true);
    try {
        const out = await lp.reconcilePendingProtections('u-lp', { apiKey: 'k' }, ctx, { ops });
        assert.equal(out.failed, 1);
        assert.equal(h.state.records[0].status, 'open', 'stays open so the next sweep retries');
        assert.equal(h.state.records[0].protectedQty, 0.4);
        assert.match(h.state.records[0].lastError, /ROLLBACK FAILED/);
        assert.match(h.state.records[0].lastError, /0\.6 BTCUSDT may be open WITHOUT protection/);
    } finally { h.restore(); }
});

test('TERM-01: order lookup errors keep the record open; unknown order ids complete it', async () => {
    const h = installRecords([rec()]);
    let err = new Error('network timeout');
    const { ctx, ops } = makeCtx(() => { throw err; });
    try {
        let out = await lp.reconcilePendingProtections('u-lp', { apiKey: 'k' }, ctx, { ops });
        assert.equal(out.failed, 1);
        assert.equal(h.state.records[0].status, 'open');
        assert.match(h.state.records[0].lastError, /order lookup failed/);

        err = new Error('Order does not exist.');
        err.code = -2013;
        out = await lp.reconcilePendingProtections('u-lp', { apiKey: 'k' }, ctx, { ops });
        assert.equal(out.failed, 0);
        assert.equal(h.state.records[0].status, 'done');
    } finally { h.restore(); }
});

test('TERM-01: sweeps are throttled per user', async () => {
    lp._internal.resetThrottle();
    const h = installRecords([rec({ userId: 'u-throttle' })]);
    const { ctx, ops, calls } = makeCtx(() => ({ status: 'NEW', executedQty: '0', avgPrice: '0' }));
    try {
        const first = await lp.reconcilePendingProtections('u-throttle', { apiKey: 'k' }, ctx, { ops, throttleMs: 60000 });
        assert.equal(first.skipped, false);
        assert.equal(first.checked, 1);
        const requestsAfterFirst = calls.filter((c) => c.fn === 'request').length;
        const second = await lp.reconcilePendingProtections('u-throttle', { apiKey: 'k' }, ctx, { ops, throttleMs: 60000 });
        assert.equal(second.skipped, true);
        assert.equal(calls.filter((c) => c.fn === 'request').length, requestsAfterFirst, 'no extra exchange calls inside the throttle window');
        // No store → skipped, never throws.
        const noStore = await lp.reconcilePendingProtections('u-other', null, ctx, { ops });
        assert.equal(noStore.skipped, true);
    } finally { h.restore(); lp._internal.resetThrottle(); }
});
