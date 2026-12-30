'use strict';

// BOT-17: quantity-accounted fill reconciliation — linked fills only, partial
// closes reduce remaining qty, PnL includes commissions + funding, hedge legs
// and unrelated same-symbol fills never leak into the trade.
const test = require('node:test');
const assert = require('node:assert/strict');
const models = require('../models');
const binance = require('../binance');
const notifications = require('../notifications');
const { __test } = require('../strategyBot');

const { accountBinanceCloseFills: account } = __test;

const trade = (over = {}) => ({
    _id: 't1', userId: 'u1', strategyId: 's1', exchange: 'binance', symbol: 'BTCUSDT', side: 'LONG',
    entryPrice: 100, quantity: 1, status: 'open', openedAt: new Date(1000),
    conditionsMet: { entryOrderId: 'E1' }, ...over,
});
const entryFill = (over = {}) => ({ id: 1, orderId: 'E1', side: 'BUY', qty: '1', price: '100', time: 1000, realizedPnl: '0', commission: '0.04', commissionAsset: 'USDT', positionSide: 'BOTH', ...over });
const exitFill = (over = {}) => ({ id: 2, orderId: 'X1', side: 'SELL', qty: '1', price: '110', time: 2000, realizedPnl: '10', commission: '0.055', commissionAsset: 'USDT', positionSide: 'BOTH', ...over });

test('BOT-17: full close PnL = realised PnL + funding − entry & exit commissions', () => {
    const acct = account([entryFill(), exitFill()], trade(), { fundingTotal: -0.02 });
    assert.equal(acct.closed, true);
    assert.equal(acct.closedQty, 1);
    assert.equal(acct.remainingQty, 0);
    assert.equal(acct.exitPrice, 110);
    assert.equal(acct.grossRealized, 10);
    assert.ok(Math.abs(acct.feesTotal - 0.095) < 1e-12, `entry 0.04 + exit 0.055 fees, got ${acct.feesTotal}`);
    assert.ok(Math.abs(acct.fundingTotal - (-0.02)) < 1e-12);
    assert.ok(Math.abs(acct.pnlSoFar - (10 - 0.02 - 0.095)) < 1e-12, `net pnl ${acct.pnlSoFar}`);
    // The realised PnL is net of fees and funding.
    assert.ok(acct.pnlSoFar < acct.grossRealized);
});

test('BOT-17: a partial close books only the closed quantity, keeps the trade open with the remaining qty, and the next reconcile tops it up without double counting', () => {
    const fills1 = [entryFill(), exitFill({ id: 2, qty: '0.4', realizedPnl: '4', commission: '0.022' })];
    const a1 = account(fills1, trade(), { fundingTotal: -0.01 });
    assert.equal(a1.closed, false);
    assert.equal(a1.closedQty, 0.4);
    assert.ok(Math.abs(a1.remainingQty - 0.6) < 1e-12);
    assert.ok(Math.abs(a1.exitPrice - 110) < 1e-12);
    assert.ok(Math.abs(a1.pnlSoFar - (4 - 0.01 - 0.04 - 0.022)) < 1e-12, `partial pnl ${a1.pnlSoFar}`);

    // Simulate what applyPartialCloseAccounting persisted on the trade.
    const afterPartial = trade({
        quantity: a1.remainingQty,
        pnl: a1.pnlSoFar,
        exitPrice: a1.exitPrice,
        conditionsMet: {
            entryOrderId: 'E1', closedQty: a1.closedQtyTotal, realizedPnlSoFar: a1.pnlSoFar,
            fees: a1.feesTotal, funding: a1.fundingTotal, partialCloses: 1,
        },
    });
    // Second reconcile: the exchange returns the same first fill plus the remaining 0.6.
    const fills2 = [...fills1, exitFill({ id: 3, orderId: 'X2', qty: '0.6', price: '105', realizedPnl: '-3', commission: '0.033', time: 3000 })];
    const a2 = account(fills2, afterPartial, { fundingTotal: -0.03 });
    assert.equal(a2.closed, true);
    assert.equal(a2.remainingQty, 0);
    assert.ok(Math.abs(a2.closedQty - 0.6) < 1e-12, 'only the newly closed 0.6 is booked now');
    assert.equal(a2.exitPrice, 105);
    assert.ok(Math.abs(a2.feesTotal - (0.04 + 0.022 + 0.033)) < 1e-12, 'entry fee not counted twice');
    assert.ok(Math.abs(a2.fundingTotal - (-0.03)) < 1e-12);
    const expected = a1.pnlSoFar + (-3) + (a2.fundingTotal - a1.fundingTotal) - 0.033;
    assert.ok(Math.abs(a2.pnlSoFar - expected) < 1e-12, `cumulative pnl ${a2.pnlSoFar} vs ${expected}`);

    // Reconciling again after the trade has no remaining quantity changes nothing.
    const closedTrade = { ...afterPartial, quantity: 0, conditionsMet: { ...afterPartial.conditionsMet, closedQty: 1, realizedPnlSoFar: a2.pnlSoFar, fees: a2.feesTotal, funding: a2.fundingTotal } };
    assert.equal(account(fills2, closedTrade, { fundingTotal: -0.03 }), null, 'no double counting once fully accounted');
});

test('BOT-17: unrelated / excess opposite fills are capped at the trade quantity and earlier fills are ignored', () => {
    // A 2.0 SELL closes a larger same-symbol position; this trade owns only 0.5 of it.
    const fills = [
        entryFill({ qty: '0.5' }),
        exitFill({ id: 9, orderId: 'OLD', qty: '1', price: '90', time: 500, realizedPnl: '-10' }), // before entry → ignored
        exitFill({ id: 10, orderId: 'XMAN', qty: '2', price: '110', time: 2000, realizedPnl: '20', commission: '0.11' }),
    ];
    const acct = account(fills, trade({ quantity: 0.5 }));
    assert.equal(acct.closed, true);
    assert.equal(acct.closedQty, 0.5, 'capped to the trade quantity');
    assert.equal(acct.exitPrice, 110);
    assert.ok(Math.abs(acct.grossRealized - 5) < 1e-12, 'realised PnL prorated to 0.5 of the 2.0 fill');
    assert.ok(Math.abs(acct.feesTotal - (0.04 + 0.0275)) < 1e-12, 'entry fee + prorated exit fee');
    assert.ok(acct.pnlSoFar < 5 && acct.pnlSoFar > 4.8);
});

test('BOT-17: hedge mode only counts exit fills from the trade own positionSide leg', () => {
    const hedged = trade({ conditionsMet: { entryOrderId: 'E1', positionSide: 'LONG' } });
    const fills = [
        entryFill({ positionSide: 'LONG' }),
        // A SELL on the SHORT leg is another position being opened/closed — never our exit.
        exitFill({ id: 5, orderId: 'SHORT1', qty: '1', positionSide: 'SHORT', realizedPnl: '999', price: '50', time: 1500 }),
        exitFill({ id: 6, orderId: 'X3', qty: '0.5', positionSide: 'LONG', realizedPnl: '2', commission: '0.02', time: 1600 }),
    ];
    const acct = account(fills, hedged);
    assert.equal(acct.closed, false, 'only half of the LONG leg closed');
    assert.equal(acct.closedQty, 0.5);
    assert.ok(Math.abs(acct.remainingQty - 0.5) < 1e-12);
    assert.ok(Math.abs(acct.grossRealized - 2) < 1e-12, 'the SHORT-leg 999 PnL is not attributed');
});

test('BOT-17: missing realizedPnl falls back to price PnL, and non-quote commission assets are flagged', () => {
    const acct = account([
        entryFill({ commission: '0.1', commissionAsset: 'BNB' }),
        exitFill({ realizedPnl: undefined, commission: '0.2', commissionAsset: 'BNB' }),
    ], trade());
    assert.equal(acct.closed, true);
    assert.equal(acct.feesIgnoredNonQuote, true);
    assert.equal(acct.feesTotal, 0, 'BNB fees cannot be valued in USDT here — flagged, not invented');
    assert.equal(acct.grossRealized, 10, '(110 - 100) * 1');
    assert.equal(acct.pnlSoFar, 10);
});

// ── checkClosedTrades integration with mocked Binance fills ──
function chain(value) {
    const p = Promise.resolve(value);
    p.select = () => p; p.lean = () => p; p.sort = () => p; p.limit = () => p;
    return p;
}

function installCheckHarness({ openTrades }) {
    const orig = {
        tradeFind: models.BotTrade.find, tradeFindByIdAndUpdate: models.BotTrade.findByIdAndUpdate,
        tradeFindOneAndUpdate: models.BotTrade.findOneAndUpdate,
        strategyFindById: models.Strategy.findById, settingsFindOne: models.Settings.findOne,
        signedRequest: binance.signedRequest, notifyTrade: notifications.notifyTrade,
    };
    const state = { closed: [], partial: [], logs: [], notified: [] };
    const matches = (t, q = {}) => Object.entries(q).every(([k, v]) => {
        if (k === 'status' && v && typeof v === 'object' && '$ne' in v) return t.status !== v.$ne;
        if (k === 'conditionsMet.alertOnly') return (t.conditionsMet?.alertOnly ?? null) !== v.$ne;
        return String(t[k] ?? '') === String(v);
    });
    models.BotTrade.find = (q = {}) => chain(openTrades.filter((t) => matches(t, q)).map((t) => ({ ...t })));
    models.BotTrade.findByIdAndUpdate = async (id, update) => { state.closed.push({ id: String(id), update }); return { acknowledged: true }; };
    models.BotTrade.findOneAndUpdate = async (filter, update) => {
        const t = openTrades.find((x) => String(x._id) === String(filter._id));
        if (!t || t.quantity !== filter.quantity) return null;
        Object.assign(t, update.$set || update);
        state.partial.push({ filter, update });
        return { ...t };
    };
    models.Strategy.findById = () => chain({ _id: 's1', userId: 'u1', name: 'S' });
    models.Settings.findOne = () => chain(null);
    notifications.notifyTrade = async (userId, payload) => { state.notified.push(payload); return null; };
    return {
        state,
        restore() {
            models.BotTrade.find = orig.tradeFind; models.BotTrade.findByIdAndUpdate = orig.tradeFindByIdAndUpdate;
            models.BotTrade.findOneAndUpdate = orig.tradeFindOneAndUpdate;
            models.Strategy.findById = orig.strategyFindById; models.Settings.findOne = orig.settingsFindOne;
            binance.signedRequest = orig.signedRequest; notifications.notifyTrade = orig.notifyTrade;
        },
    };
}

const BINANCE_STORE = { exchange: 'binance', apiKey: 'k', apiSecret: 's', testnet: false };

test('BOT-17: checkClosedTrades applies a partial close in place (qty shrinks, realised PnL booked, still open)', async () => {
    const openTrade = trade({ _id: 't-part', userId: 'u-h', strategyId: 's1', quantity: 1, conditionsMet: { entryOrderId: 'E1', alertOnly: false } });
    const h = installCheckHarness({ openTrades: [openTrade] });
    binance.signedRequest = async ({ method, path, params }) => {
        if (path === '/fapi/v1/userTrades') return { ok: true, data: [entryFill(), exitFill({ id: 2, qty: '0.4', realizedPnl: '4', commission: '0.022' })] };
        if (path === '/fapi/v1/income') return { ok: true, data: [{ income: '-0.01' }] };
        if (path === '/fapi/v2/positionRisk') return { ok: true, data: [{ symbol: 'BTCUSDT', positionAmt: '0.6', entryPrice: '100', positionSide: 'BOTH' }] };
        throw new Error(`Unexpected Binance call ${method} ${path}`);
    };
    try {
        await __test.checkClosedTrades('u-h', BINANCE_STORE, 's1');
        assert.equal(h.state.closed.length, 0, 'trade is NOT closed on a partial close');
        assert.equal(h.state.partial.length, 1);
        const { filter, update } = h.state.partial[0];
        assert.deepEqual({ status: filter.status, quantity: filter.quantity }, { status: 'open', quantity: 1 });
        const set = update.$set;
        assert.ok(Math.abs(set.quantity - 0.6) < 1e-12, 'remaining quantity 0.6');
        assert.ok(Math.abs(set.pnl - (4 - 0.01 - 0.04 - 0.022)) < 1e-12, 'realised PnL net of entry+exit fees and funding');
        assert.equal(set.conditionsMet.closedQty, 0.4);
        assert.equal(set.conditionsMet.fees, 0.062);
        assert.equal(set.conditionsMet.funding, -0.01);
        assert.equal(set.conditionsMet.partialCloses, 1);
        assert.equal(openTrade.quantity, 0.6, 'the open record now carries the remaining qty');
        assert.equal(openTrade.status, 'open');
    } finally {
        h.restore();
    }
});

test('BOT-17: checkClosedTrades closes a fully filled trade even when a same-symbol position still exists, with fees + funding in PnL', async () => {
    const openTrade = trade({ _id: 't-full', userId: 'u-h2', strategyId: 's1', quantity: 1, conditionsMet: { entryOrderId: 'E1', alertOnly: false, positionSide: 'LONG' } });
    const h = installCheckHarness({ openTrades: [openTrade] });
    binance.signedRequest = async ({ method, path, params }) => {
        if (path === '/fapi/v1/userTrades') return { ok: true, data: [entryFill({ positionSide: 'LONG' }), exitFill({ positionSide: 'LONG' })] };
        if (path === '/fapi/v1/income') return { ok: true, data: [{ income: '-0.02' }] };
        // A manual/other position still exists on the symbol — the old symbol-only check would have kept the trade open.
        if (path === '/fapi/v2/positionRisk') return { ok: true, data: [{ symbol: 'BTCUSDT', positionAmt: '0.3', entryPrice: '100', positionSide: 'BOTH' }] };
        throw new Error(`Unexpected Binance call ${method} ${path}`);
    };
    try {
        await __test.checkClosedTrades('u-h2', BINANCE_STORE, 's1');
        assert.equal(h.state.closed.length, 1, 'trade closed by fill accounting even though a position remains on the symbol');
        const update = h.state.closed[0].update;
        assert.equal(update.status, 'closed');
        assert.equal(update.exitPrice, 110);
        assert.ok(Math.abs(update.pnl - (10 - 0.02 - 0.095)) < 1e-12, `net pnl ${update.pnl}`);
        assert.equal(update.conditionsMet.closeSource, 'exchange');
        assert.equal(update.conditionsMet.fees, 0.095);
        assert.equal(update.conditionsMet.funding, -0.02);
        assert.equal(update.conditionsMet.closedQty, 1);
    } finally {
        h.restore();
    }
});
