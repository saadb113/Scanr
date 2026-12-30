'use strict';

// Position-scoped terminal protection/close tests [TERM-01..06, TERM-11..13, DASH-02,06,07, SYS-31].
const test = require('node:test');
const assert = require('node:assert/strict');
const ops = require('../terminalOps');

function makeCtx(initial = {}) {
    const state = {
        positions: initial.positions || [{ symbol: 'BTCUSDT', positionAmt: '0.1', entryPrice: '100', markPrice: '100', positionSide: 'LONG' }],
        algos: initial.algos || [],
        dual: !!initial.dual,
        seq: 100,
        failAlgoFetch: !!initial.failAlgoFetch, failDelete: new Set(initial.failDelete || []), failPlaceType: new Set(initial.failPlaceType || []),
        rejectOrder: !!initial.rejectOrder, fillRatio: initial.fillRatio != null ? initial.fillRatio : 1, executedOverride: initial.executedOverride != null ? initial.executedOverride : null,
        calls: [],
    };
    const ctx = {
        state,
        async request(method, path, params = {}) {
            state.calls.push({ method, path, params: { ...params } });
            if (method === 'GET' && path === '/fapi/v2/positionRisk') {
                return state.positions.filter((p) => !params.symbol || p.symbol === params.symbol);
            }
            if (method === 'GET' && path === '/fapi/v1/openAlgoOrders') {
                if (state.failAlgoFetch) throw new Error('algo fetch timeout');
                return state.algos.filter((a) => !params.symbol || a.symbol === params.symbol);
            }
            if (method === 'POST' && path === '/fapi/v1/algoOrder') {
                if (state.failPlaceType.has(params.type)) throw new Error(`venue rejected ${params.type}`);
                assert.ok(!('closePosition' in params), 'protection must never use closePosition');
                const a = { algoId: 'A' + (++state.seq), ...params };
                state.algos.push(a);
                return { algoId: a.algoId };
            }
            if (method === 'DELETE' && path === '/fapi/v1/algoOrder') {
                if (state.failDelete.has(String(params.algoId))) throw new Error('venue cancel failed');
                state.algos = state.algos.filter((a) => String(a.algoId) !== String(params.algoId));
                return { algoId: params.algoId };
            }
            if (method === 'POST' && path === '/fapi/v1/order') {
                if (state.rejectOrder) throw new Error('Order would immediately trigger');
                const pos = state.positions.find((p) => p.symbol === params.symbol && (String(params.positionSide || '') === String(p.positionSide || 'LONG') || !state.dual));
                assert.ok(pos, 'close order has a matching position');
                assert.ok(params.quantity > 0, 'sized close');
                if (!state.dual) assert.equal(params.reduceOnly, 'true', 'one-way closes must be reduce-only');
                const signed = pos.positionAmt.startsWith('-') ? -1 : 1;
                const orderSideSign = params.side === 'SELL' ? -1 : 1;
                assert.equal(orderSideSign, -signed, 'close side must oppose position side');
                const qty = Number(params.quantity);
                const executed = state.executedOverride != null ? state.executedOverride : qty * state.fillRatio;
                const remaining = Math.abs(Number(pos.positionAmt)) - executed;
                pos.positionAmt = String((remaining > 1e-12 ? signed * remaining : 0));
                state.positions = state.positions.filter((p) => Math.abs(Number(p.positionAmt)) > 1e-12 || p.keep !== false);
                return { orderId: 'M' + (++state.seq), status: executed >= qty ? 'FILLED' : 'PARTIALLY_FILLED', executedQty: String(executed), avgPrice: pos.markPrice };
            }
            throw new Error(`unexpected ${method} ${path}`);
        },
        getFilters: async () => ({ tickSize: 0.1, stepSize: 0.001, minQty: 0.001 }),
        dual: async () => state.dual,
        roundToTick: (v, tick) => Number((Math.round(v / tick) * tick).toFixed(8)),
        roundDownToStep: (v, step) => Number((Math.floor(v / step) * step).toFixed(8)),
        markPrice: async () => state.positions[0]?.markPrice ? Number(state.positions[0].markPrice) : 0,
    };
    return ctx;
}

test('TERM-01/03: protection is quantity-scoped reduce-only; partial bracket failure cancels the created leg and reports stray IDs if cleanup fails', async () => {
    const ctx = makeCtx({ positions: [{ symbol: 'BTCUSDT', positionAmt: '0.1', entryPrice: '100', markPrice: '100', positionSide: 'LONG' }], failPlaceType: ['TAKE_PROFIT_MARKET'] });
    await assert.rejects(() => ops.placeProtection(ctx, { symbol: 'BTCUSDT', side: 'Buy', size: 0.1, markPrice: 100, positionSide: 'LONG' }, { sl: 95, tp: 110 }), (err) => {
        assert.equal(err.protectionFailed, true);
        assert.match(err.message, /venue rejected TAKE_PROFIT_MARKET/);
        assert.deepEqual(err.strayOrderIds, []);
        return true;
    });
    // SL was created then cancelled after TP failed → zero protection orders left.
    assert.equal(ctx.state.algos.length, 0);
    const slPost = ctx.state.calls.find((c) => c.method === 'POST' && c.params.type === 'STOP_MARKET');
    assert.equal(slPost.params.quantity, 0.1);
    assert.equal(slPost.params.reduceOnly, 'true');
    assert.equal(slPost.params.side, 'SELL');
    assert.ok(!('closePosition' in slPost.params));
    assert.ok(ctx.state.calls.some((c) => c.method === 'DELETE' && c.path === '/fapi/v1/algoOrder'), 'created SL must be cancelled on partial failure');

    // Cleanup failure: stray SL id must be surfaced, never swallowed.
    const ctx2 = makeCtx({ positions: [{ symbol: 'BTCUSDT', positionAmt: '0.1', entryPrice: '100', markPrice: '100', positionSide: 'LONG' }], failPlaceType: ['TAKE_PROFIT_MARKET'], failDelete: ['A101'] });
    await assert.rejects(() => ops.placeProtection(ctx2, { symbol: 'BTCUSDT', side: 'Buy', size: 0.1, markPrice: 100 }, { sl: 95, tp: 110 }), (err) => {
        assert.deepEqual(err.strayOrderIds, ['A101']);
        assert.match(err.message, /A101/);
        return true;
    });
    assert.equal(ctx2.state.algos.length, 1, 'stray SL is explicitly reported and still tracked in venue');
});

test('TERM-11: wrong-side or unverifiable SL/TP is rejected before any venue order is placed', async () => {
    const ctx = makeCtx();
    const pos = { symbol: 'BTCUSDT', side: 'Buy', size: 0.1, markPrice: 100 };
    await assert.rejects(() => ops.placeProtection(ctx, pos, { sl: 105, tp: 110 }), /Stop-loss must be below/);
    await assert.rejects(() => ops.placeProtection(ctx, pos, { sl: 95, tp: 90 }), /Take-profit must be above/);
    await assert.rejects(() => ops.placeProtection(ctx, { ...pos, markPrice: 0, avgPrice: 0 }, { sl: 95 }), /no reference price/);
    assert.equal(ctx.state.calls.filter((c) => c.method === 'POST' || c.method === 'DELETE').length, 0);
    // Short mirrors the rules.
    const short = { symbol: 'ETHUSDT', side: 'Sell', size: 1, markPrice: 200 };
    await assert.rejects(() => ops.placeProtection(ctx, short, { sl: 190, tp: 180 }), /Stop-loss must be above/);
    await assert.rejects(() => ops.placeProtection(ctx, short, { sl: 210, tp: 220 }), /Take-profit must be below/);
    assert.equal(ctx.state.calls.filter((c) => c.method === 'POST').length, 0);
});

test('TERM-06: hedge mode protection uses positionSide + quantity and never reduceOnly or closePosition', async () => {
    const ctx = makeCtx({ dual: true });
    await ops.placeProtection(ctx, { symbol: 'BTCUSDT', side: 'Buy', size: 0.1, markPrice: 100, positionSide: 'LONG' }, { sl: 95, tp: 110 });
    const posts = ctx.state.calls.filter((c) => c.method === 'POST');
    assert.equal(posts.length, 2);
    for (const p of posts) {
        assert.equal(p.params.positionSide, 'LONG');
        assert.equal(p.params.quantity, 0.1);
        assert.ok(!('reduceOnly' in p.params), 'hedge mode must not send reduceOnly');
        assert.ok(!('closePosition' in p.params));
    }
});

test('TERM-04/DASH-07: close is submitted BEFORE protection is touched; a rejected close leaves protection intact', async () => {
    const algos = [{ algoId: 'SL1', symbol: 'BTCUSDT', type: 'STOP_MARKET', side: 'SELL', triggerPrice: 95, positionSide: 'LONG' }];
    const ctx = makeCtx({ algos, rejectOrder: true });
    await assert.rejects(() => ops.closePositionScoped(ctx, { symbol: 'BTCUSDT', side: 'Buy' }), /Order would immediately trigger/);
    assert.equal(ctx.state.algos.length, 1, 'protection must survive a rejected close');
    assert.equal(ctx.state.calls.filter((c) => c.method === 'DELETE').length, 0, 'no protection cancelled before close succeeded');
});

test('TERM-02/DASH-02: add-on rollback closes only the filled add-on quantity and leaves the pre-existing protection alone', async () => {
    const algos = [{ algoId: 'SL0', symbol: 'BTCUSDT', type: 'STOP_MARKET', side: 'SELL', triggerPrice: 90, positionSide: 'LONG', quantity: 1 }];
    // Existing 1 BTC long + 0.1 filled add-on = 1.1 position.
    const ctx = makeCtx({ algos, positions: [{ symbol: 'BTCUSDT', positionAmt: '1.1', entryPrice: '100', markPrice: '100', positionSide: 'LONG' }] });
    ctx.state.executedOverride = 0.1;
    const res = await ops.closePositionScoped(ctx, { symbol: 'BTCUSDT', side: 'Buy', quantity: 0.1, cleanupProtection: false });
    assert.equal(res.executedQty, 0.1);
    assert.equal(Number(ctx.state.positions[0].positionAmt), 1.0, 'original 1 BTC position untouched');
    assert.equal(ctx.state.algos.length, 1, 'pre-existing protection untouched');
    const order = ctx.state.calls.find((c) => c.method === 'POST' && c.path === '/fapi/v1/order');
    assert.equal(order.params.quantity, 0.1);
    assert.equal(order.params.reduceOnly, 'true');
});

test('TERM-05: algo fetch failure marks positions protectionUnknown, and protection replacement fails closed without mutating anything', async () => {
    const ctx = makeCtx({ algos: [{ algoId: 'SL1', symbol: 'BTCUSDT', type: 'STOP_MARKET', side: 'SELL', triggerPrice: 95 }], failAlgoFetch: true });
    const positions = await ops.listPositions(ctx);
    assert.equal(positions[0].protectionUnknown, true);
    assert.equal(positions[0].stopLoss, null);
    assert.equal(positions[0].takeProfit, null);
    await assert.rejects(() => ops.replaceProtection(ctx, { symbol: 'BTCUSDT', side: 'Buy', body: { sl: 94 } }), /algo fetch timeout/);
    assert.equal(ctx.state.calls.filter((c) => c.method === 'POST' || c.method === 'DELETE').length, 0, 'no orders placed or cancelled on unreadable state');
});

test('TERM-12/13/DASH-06/SYS-31: editing only TP keeps SL; blank = keep; clear removes only the named leg; invalid input changes nothing', async () => {
    const ctx = makeCtx({ algos: [
        { algoId: 'SL1', symbol: 'BTCUSDT', type: 'STOP_MARKET', side: 'SELL', triggerPrice: 95, quantity: 0.1, positionSide: 'LONG' },
        { algoId: 'TP1', symbol: 'BTCUSDT', type: 'TAKE_PROFIT_MARKET', side: 'SELL', triggerPrice: 110, quantity: 0.1, positionSide: 'LONG' },
    ] });
    // Edit TP only (SL blank → keep).
    const r1 = await ops.replaceProtection(ctx, { symbol: 'BTCUSDT', side: 'Buy', body: { sl: '', tp: 112 } });
    assert.equal(r1.stopLoss, 95); assert.equal(r1.takeProfit, 112);
    const algos1 = ctx.state.algos;
    assert.equal(algos1.filter((a) => a.type === 'STOP_MARKET').length, 1);
    assert.equal(algos1.find((a) => a.type === 'STOP_MARKET').algoId, 'SL1', 'existing SL untouched');
    assert.equal(algos1.filter((a) => a.type === 'TAKE_PROFIT_MARKET').length, 1);
    assert.equal(algos1.find((a) => a.type === 'TAKE_PROFIT_MARKET').triggerPrice, 112);
    assert.ok(!algos1.some((a) => a.algoId === 'TP1'), 'old TP replaced');
    // New TP placed before old TP deleted.
    const tpPostIdx = ctx.state.calls.findIndex((c) => c.method === 'POST' && c.params.type === 'TAKE_PROFIT_MARKET');
    const delIdx = ctx.state.calls.findIndex((c) => c.method === 'DELETE' && c.params.algoId === 'TP1');
    assert.ok(tpPostIdx >= 0 && delIdx > tpPostIdx, 'place-new before delete-old');

    // Invalid value rejected with zero venue orders placed or cancelled.
    const mutatingBefore = ctx.state.calls.filter((c) => c.method === 'POST' || c.method === 'DELETE').length;
    await assert.rejects(() => ops.replaceProtection(ctx, { symbol: 'BTCUSDT', side: 'Buy', body: { sl: 'abc', tp: 113 } }), /Stop-loss must be a positive number/);
    await assert.rejects(() => ops.replaceProtection(ctx, { symbol: 'BTCUSDT', side: 'Buy', body: { sl: -5 } }), /Stop-loss must be a positive number/);
    assert.equal(ctx.state.calls.filter((c) => c.method === 'POST' || c.method === 'DELETE').length, mutatingBefore, 'invalid payload placed/cancelled no orders');

    // Explicit clear of TP removes only TP; SL stays.
    const r2 = await ops.replaceProtection(ctx, { symbol: 'BTCUSDT', side: 'Buy', body: { clearTp: true } });
    assert.equal(r2.takeProfit, 0); assert.equal(r2.stopLoss, 95);
    assert.equal(ctx.state.algos.filter((a) => a.type === 'STOP_MARKET').length, 1);
    assert.equal(ctx.state.algos.filter((a) => a.type === 'TAKE_PROFIT_MARKET').length, 0);
});

test('TERM-06/DASH-02: hedge long+short are identified by side; closing short leaves long and its protection untouched', async () => {
    const ctx = makeCtx({
        dual: true,
        positions: [
            { symbol: 'BTCUSDT', positionAmt: '1', entryPrice: '100', markPrice: '100', positionSide: 'LONG' },
            { symbol: 'BTCUSDT', positionAmt: '-0.5', entryPrice: '105', markPrice: '100', positionSide: 'SHORT' },
        ],
        algos: [
            { algoId: 'LONG_SL', symbol: 'BTCUSDT', type: 'STOP_MARKET', side: 'SELL', triggerPrice: 90, positionSide: 'LONG' },
            { algoId: 'SHORT_SL', symbol: 'BTCUSDT', type: 'STOP_MARKET', side: 'BUY', triggerPrice: 110, positionSide: 'SHORT' },
        ],
    });
    await assert.rejects(() => ops.closePositionScoped(ctx, { symbol: 'BTCUSDT' }), /specify side/);
    await assert.rejects(() => ops.replaceProtection(ctx, { symbol: 'BTCUSDT', body: { sl: 92 } }), /specify side/);
    // Close the short leg only.
    await ops.closePositionScoped(ctx, { symbol: 'BTCUSDT', side: 'Sell' });
    assert.equal(Number(ctx.state.positions.find((p) => p.positionSide === 'LONG').positionAmt), 1, 'long untouched');
    assert.ok(ctx.state.algos.some((a) => a.algoId === 'LONG_SL'), 'long protection untouched');
    assert.ok(!ctx.state.algos.some((a) => a.algoId === 'SHORT_SL'), 'short protection cleaned after confirmed full close');
    const risk = await ops.listPositions(ctx);
    assert.equal(risk.length, 1);
    assert.equal(risk[0].stopLoss, 90, 'long row keeps its own SL');
});
