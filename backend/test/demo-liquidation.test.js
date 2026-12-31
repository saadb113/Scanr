'use strict';

// TERM-21: demo broker maintenance-margin liquidation.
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

function installDemo({ balance = 10000, positions = [] } = {}) {
    const state = {
        account: { userId: 'u-demo', balance, startingBalance: 10000, orderSeq: 0 },
        positions: positions.map((p) => ({ userId: 'u-demo', assetClass: 'crypto', market: 'futures', qty: 1, leverage: 1, margin: 0, marginRate: 0, quoteToAccountRate: 1, sl: 0, tp: 0, openedAt: new Date(), ...p })),
        orders: [],
        trades: [],
    };
    const orig = {
        accFindOne: models.DemoAccount.findOne, accFindOneAndUpdate: models.DemoAccount.findOneAndUpdate,
        accUpdateOne: models.DemoAccount.updateOne, accExists: models.DemoAccount.exists,
        posFind: models.DemoPosition.find, posDelete: models.DemoPosition.findOneAndDelete, posCreate: models.DemoPosition.create,
        ordFind: models.DemoOrder.find,
        tradeFind: models.DemoTrade.find, tradeCreate: models.DemoTrade.create,
        notifyTrade: notifications.notifyTrade,
    };
    const notificationsSent = [];

    models.DemoAccount.findOne = (q) => chain(q && q.userId === 'u-demo' ? { ...state.account } : null);
    models.DemoAccount.exists = async (q) => (q && q.userId === 'u-demo' ? { _id: 'demo-acc' } : null);
    models.DemoAccount.findOneAndUpdate = async (q, upd) => {
        state.account.orderSeq += upd?.$inc?.orderSeq || 0;
        return { ...state.account };
    };
    models.DemoAccount.updateOne = async (q, upd) => {
        state.account.balance += upd?.$inc?.balance || 0;
        return { acknowledged: true };
    };
    models.DemoPosition.find = (q = {}) => chain(state.positions
        .filter((p) => p.userId === (q.userId || p.userId) && (!q.source?.$ne || p.source !== q.source.$ne))
        .map((p) => ({ ...p })));
    models.DemoPosition.findOneAndDelete = async (q) => {
        const idx = state.positions.findIndex((p) => String(p._id) === String(q._id));
        if (idx < 0) return null;
        return { ...state.positions.splice(idx, 1)[0] };
    };
    models.DemoPosition.create = async (doc) => {
        const pos = { _id: `pos-${state.positions.length + 1}`, ...doc };
        state.positions.push(pos);
        return { ...pos, toObject: () => ({ ...pos }) };
    };
    models.DemoOrder.find = () => chain(state.orders);
    models.DemoTrade.find = (q = {}) => chain(state.trades.filter((t) => t.userId === (q.userId || t.userId)));
    models.DemoTrade.create = async (doc) => { state.trades.push(doc); return doc; };
    notifications.notifyTrade = async (userId, payload) => { notificationsSent.push({ userId, payload }); return null; };

    return {
        state, notificationsSent,
        setMark(symbol, price, assetClass = 'crypto') {
            demo._internal._priceCache.set(demo._internal.priceKey(assetClass, symbol), { at: Date.now(), price });
        },
        restore() {
            models.DemoAccount.findOne = orig.accFindOne;
            models.DemoAccount.findOneAndUpdate = orig.accFindOneAndUpdate;
            models.DemoAccount.updateOne = orig.accUpdateOne;
            models.DemoAccount.exists = orig.accExists;
            models.DemoPosition.find = orig.posFind;
            models.DemoPosition.findOneAndDelete = orig.posDelete;
            models.DemoPosition.create = orig.posCreate;
            models.DemoOrder.find = orig.ordFind;
            models.DemoTrade.find = orig.tradeFind;
            models.DemoTrade.create = orig.tradeCreate;
            notifications.notifyTrade = orig.notifyTrade;
            demo._internal._priceCache.clear();
        },
    };
}

const LONG_10X = {
    _id: 'pos-1', symbol: 'BTCUSDT', assetClass: 'crypto', side: 'Buy', qty: 100, entryPrice: 100,
    leverage: 10, margin: 1000, marginRate: 0.1, quoteToAccountRate: 1, sl: 0, tp: 0, source: 'terminal',
};

test('TERM-21: liquidation price formula — 10x long/short, 1x long never liquidates, forex uses 1/marginRate', () => {
    const liq = demo._internal.liquidationPrice;
    const long = liq(LONG_10X);
    assert.ok(Math.abs(long - (100 * 0.9) / 0.995) < 1e-9, `10x long liq ${long}`);
    const short = liq({ ...LONG_10X, side: 'Sell' });
    assert.ok(Math.abs(short - (100 * 1.1) / 1.005) < 1e-9, `10x short liq ${short}`);
    assert.equal(liq({ ...LONG_10X, leverage: 1, margin: 10000, marginRate: 1 }), 0, '1x long has no liquidation price (cannot lose more than the position value)');
    const fx = liq({ assetClass: 'forex', side: 'Buy', entryPrice: 1.10, leverage: 50, marginRate: 0.02, quoteToAccountRate: 1 });
    assert.ok(Math.abs(fx - (1.10 * 0.98) / 0.99) < 1e-9, `forex 50x long liq ${fx}`);
    assert.equal(demo._internal.maintenanceMarginRate({ assetClass: 'crypto' }), 0.005);
    assert.equal(demo._internal.maintenanceMarginRate({ assetClass: 'forex', marginRate: 0.02 }), 0.01);
});

test('TERM-21: 10x long falls through liquidation → closed at/near liquidation price, reason=liquidation, user notified', async () => {
    const h = installDemo({ balance: 10000, positions: [LONG_10X] });
    h.setMark('BTCUSDT', 90); // below liq 90.4523
    try {
        const st = await demo.status('u-demo');
        // TERM-22 gap model: mark 90 is already through liq 90.4523, so the
        // fill is at the first available price (90) less liquidation slippage
        // (0.1% -> 89.91) less spread+slippage (2bp -> 89.892018). Gross PnL
        // -1010.80 less exit commission 3.60 = -1014.39, capped at the
        // isolated margin of 1000.
        const expectedExit = 89.892018;
        const expectedPnl = -1000;

        assert.equal(st.openPositions, 0, 'position was liquidated');
        assert.equal(h.state.positions.length, 0);
        assert.equal(h.state.trades.length, 1);
        const trade = h.state.trades[0];
        assert.equal(trade.closeReason, 'liquidation');
        assert.ok(Math.abs(trade.exitPrice - expectedExit) < 1e-9, `exit ${trade.exitPrice}`);
        assert.equal(trade.pnl, expectedPnl, 'loss capped at isolated margin');
        assert.ok(trade.fee > 0, 'exit commission recorded');
        assert.ok(Math.abs(st.balance - (10000 + expectedPnl)) < 1e-6, 'balance reflects the liquidation loss');
        assert.ok(Math.abs(st.equity - st.balance) < 1e-6);
        assert.ok(st.equity > 0, 'equity is positive after the liquidation');

        assert.equal(h.notificationsSent.length, 1);
        assert.equal(h.notificationsSent[0].userId, 'u-demo');
        assert.match(h.notificationsSent[0].payload.title, /Liquidated: BTCUSDT LONG/);
        assert.equal(h.notificationsSent[0].payload.data.event, 'demo_liquidation');

        // History shows the liquidation.
        const hist = await demo.history('u-demo', 90);
        assert.equal(hist.trades.length, 1);
        assert.equal(hist.trades[0].closeReason, 'liquidation');
        assert.ok(Math.abs(hist.trades[0].exitPrice - expectedExit) < 1e-9);
    } finally {
        h.restore();
    }
});

test('TERM-21: a 10x long above its liquidation price stays open and shows a real liquidation price', async () => {
    const h = installDemo({ balance: 10000, positions: [LONG_10X] });
    h.setMark('BTCUSDT', 91); // above liq 90.4523
    try {
        const positions = await demo.listPositions('u-demo');
        assert.equal(positions.length, 1, 'not liquidated above the liquidation price');
        const liq = (100 * 0.9) / 0.995;
        assert.ok(Math.abs(positions[0].liquidationPrice - liq) < 1e-9, 'listPositions returns the real liquidation price (was 0)');
        assert.ok(positions[0].liquidationPrice < positions[0].markPrice, 'long liquidation sits below the mark');
        const st = await demo.status('u-demo');
        assert.equal(st.openPositions, 1);
        assert.equal(h.state.trades.length, 0);
        assert.equal(h.notificationsSent.length, 0);
    } finally {
        h.restore();
    }
});

test('TERM-21: 10x short is liquidated when price rises through its liquidation price', async () => {
    const h = installDemo({ balance: 10000, positions: [{ ...LONG_10X, side: 'Sell' }] });
    h.setMark('BTCUSDT', 110); // above short liq 109.4527
    try {
        const st = await demo.status('u-demo');
        assert.equal(st.openPositions, 0);
        assert.equal(h.state.trades[0].closeReason, 'liquidation');
        // TERM-22: gap fill at mark 110 + 0.1% liq slippage (110.11) + spread/slippage.
        assert.ok(Math.abs(h.state.trades[0].exitPrice - 110.132022) < 1e-9, `exit ${h.state.trades[0].exitPrice}`);
        assert.equal(h.state.trades[0].pnl, -1000, 'capped at isolated margin');
        assert.ok(st.equity > 0);
    } finally {
        h.restore();
    }
});

test('TERM-21: liquidation loss is capped at the posted margin and the balance is floored at zero', async () => {
    // Under-margined legacy position: posted margin 500, formula loss ~964 → capped at 500.
    const h = installDemo({ balance: 10000, positions: [{ ...LONG_10X, margin: 500 }] });
    h.setMark('BTCUSDT', 90);
    try {
        const st = await demo.status('u-demo');
        assert.equal(h.state.trades[0].closeReason, 'liquidation');
        assert.equal(h.state.trades[0].pnl, -500, 'loss capped at the posted margin');
        assert.equal(st.balance, 9500);
        assert.equal(st.equity, 9500);
    } finally {
        h.restore();
    }

    // Balance smaller than the margin: the account can never go below zero.
    const h2 = installDemo({ balance: 300, positions: [{ ...LONG_10X, margin: 500 }] });
    h2.setMark('BTCUSDT', 90);
    try {
        const st = await demo.status('u-demo');
        assert.equal(st.balance, 0, 'balance floored at zero');
        assert.equal(st.equity, 0);
        assert.equal(h2.state.trades[0].closeReason, 'liquidation');
    } finally {
        h2.restore();
    }
});

test('TERM-21: a protective stop above the liquidation price still fires as SL (not liquidation)', async () => {
    const h = installDemo({ balance: 10000, positions: [{ ...LONG_10X, sl: 92 }] });
    h.setMark('BTCUSDT', 90);
    try {
        const st = await demo.status('u-demo');
        assert.equal(h.state.trades[0].closeReason, 'sl');
        // TERM-22: gap through the 92 stop fills at the mark (90) less costs.
        assert.ok(Math.abs(h.state.trades[0].exitPrice - 89.982) < 1e-9, `exit ${h.state.trades[0].exitPrice}`);
        assert.equal(h.notificationsSent.length, 0, 'no liquidation notification for a normal stop-out');
        assert.ok(st.equity > 0);
    } finally {
        h.restore();
    }
});
