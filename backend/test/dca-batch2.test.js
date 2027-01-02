'use strict';
// Batch 2 DCA High regression tests. Fakes/mocks only; no network orders, no DB.
const test = require('node:test');
const assert = require('node:assert/strict');
const { DcaBot, DcaDeal, BotLog, GridBot } = require('../models');
const dcaBot = require('../dcaBot');
const dcaRoutes = require('../dca_routes');

function clone(v) { return v == null ? v : JSON.parse(JSON.stringify(v)); }
function installFakes({ bot, deal, broker }) {
    const orig = { dealFindOne: DcaDeal.findOne, dealUpdateOne: DcaDeal.updateOne, dealFindById: DcaDeal.findById, dealCreate: DcaDeal.create, dealExists: DcaDeal.exists,
        botUpdateOne: DcaBot.updateOne, botFindById: DcaBot.findById, botFindOne: DcaBot.findOne, botCreate: DcaBot.create, botDeleteOne: DcaBot.deleteOne, logCreate: BotLog.create, gridFindOne: GridBot.findOne };
    const state = { bot: clone(bot), deal: clone(deal), logs: [], broker, notifications: [] };
    const matches = (o, f) => Object.entries(f || {}).every(([k, v]) => {
        if (v && typeof v === 'object' && '$in' in v) return v.$in.map(String).includes(String(o[k]));
        if (v && typeof v === 'object' && '$ne' in v) return String(o[k]) !== String(v.$ne);
        return String(o[k]) === String(v);
    });
    const query = (value) => ({ sort: () => query(value), limit: () => query(value), select: () => query(value), lean: async () => clone(value), then: (res, rej) => Promise.resolve(clone(value)).then(res, rej) });
    DcaDeal.findOne = (f) => query(state.deal && matches(state.deal, f) ? state.deal : null);
    DcaDeal.findById = (id) => query(state.deal && String(state.deal._id) === String(id) ? state.deal : null);
    DcaDeal.exists = async (f) => (state.deal && matches(state.deal, f) ? { _id: state.deal._id } : null);
    DcaDeal.updateOne = async (f, u) => { if (state.deal && matches(state.deal, f)) { Object.assign(state.deal, clone(u.$set || {})); if (u.$inc) for (const [k, v] of Object.entries(u.$inc)) state.deal[k] = (Number(state.deal[k]) || 0) + v; return { modifiedCount: 1 }; } return { modifiedCount: 0 }; };
    DcaDeal.create = async (doc) => { state.deal = clone(doc); return clone(state.deal); };
    DcaBot.updateOne = async (f, u) => { Object.assign(state.bot, clone(u.$set || {})); if (u.$inc) for (const [k, v] of Object.entries(u.$inc)) state.bot[k] = (Number(state.bot[k]) || 0) + v; return { modifiedCount: 1 }; };
    DcaBot.findOne = (f) => query(matches(state.bot, f || {}) ? state.bot : null);
    DcaBot.findById = () => query(state.bot);
    BotLog.create = async (doc) => { state.logs.push(doc); return doc; };
    GridBot.findOne = () => query(null);
    dcaBot.setBrokerFactory(() => broker);
    dcaBot.setNotifier(async (_bot, n) => { state.notifications.push(n); });
    return { state, restore() {
        Object.assign(DcaDeal, { findOne: orig.dealFindOne, updateOne: orig.dealUpdateOne, findById: orig.dealFindById, create: orig.dealCreate, exists: orig.dealExists });
        Object.assign(DcaBot, { updateOne: orig.botUpdateOne, findById: orig.botFindById, findOne: orig.botFindOne, create: orig.botCreate, deleteOne: orig.botDeleteOne });
        BotLog.create = orig.logCreate; GridBot.findOne = orig.gridFindOne; dcaBot.setNotifier(null); dcaBot.setBrokerFactory(null); dcaBot.setTriggerEvaluator(null);
    } };
}
function makeBot(o = {}) { return { _id: 'b1', userId: 'u1', name: 'Test DCA', symbol: 'BTCUSDT', venue: 'binance', exchangeAccount: 'demo:paper', direction: 'long', status: 'running', baseOrderSize: 100, safetyOrderSize: 50, safetyOrderSizeScale: 1.5, maxSafetyOrders: 3, priceDeviationPct: 5, priceDeviationScale: 1, takeProfitPct: 3, stopLossPct: 2, cooldownAfterCloseMinutes: 15, leverage: 1, entryTrigger: 'immediate', closedDeals: 0, realizedPnl: 0, feesPaid: 0, ...o }; }
function makeDeal(o = {}) { return { _id: 'd1', dcaBotId: 'b1', userId: 'u1', symbol: 'BTCUSDT', direction: 'long', status: 'active', baseOrderId: 'base1', baseOrderPrice: 100, baseOrderQty: 1, safetyOrders: [], safetyOrdersFilled: 0, pendingSafety: null, safetySkippedLevel: 0, averageEntryPrice: 100, totalQty: 1, closedQty: 0, realizedGross: 0, partialExits: [], fees: 0, takeProfitPrice: 103, stopLossPrice: 98, tpOrderId: '', tpOrderPrice: 0, slOrderId: '', slOrderPrice: 0, tpRecordedQty: 0, tpRecordedCommission: 0, slRecordedQty: 0, slRecordedCommission: 0, openedAt: new Date(1000), ...o }; }
function makeBroker(orders = [], { price = 100, tickSize = 0.01, balance = 100000 } = {}) {
    let seq = 100; const calls = [];
    return { calls, orders, paper: true,
        async getFilters() { return { stepSize: 0.001, tickSize, minQty: 0.001, minNotional: 0 }; },
        async getPrice() { return typeof price === 'function' ? price() : price; },
        async getBalance() { return balance; }, async getAvailableBalance() { return balance; },
        async setLeverage() { return { ok: true }; },
        async getPosition() { return { size: 1, entryPrice: 100, side: 'long', legs: [{ positionSide: 'LONG', size: 1, qty: 1, entryPrice: 100 }] }; },
        async getOrder(_s, id) { const o = orders.find((x) => String(x.orderId) === String(id)); if (!o) throw new Error(`Order not found ${id}`); return clone(o); },
        async cancelOrder(_s, id) { calls.push({ m: 'cancel', id: String(id) }); const o = orders.find((x) => String(x.orderId) === String(id)); if (o && o.status === 'NEW') o.status = 'CANCELED'; return { ok: true }; },
        async placeLimit(p) { const o = { orderId: `L${++seq}`, type: 'LIMIT', status: 'NEW', executedQty: 0, commission: 0, avgPrice: 0, updateTime: Date.now(), origQty: p.quantity, ...p }; orders.push(o); calls.push({ m: 'placeLimit', ...p, id: o.orderId }); return clone(o); },
        async placeStopMarket(p) { const o = { orderId: `S${++seq}`, type: 'STOP_MARKET', status: 'NEW', executedQty: 0, commission: 0, avgPrice: 0, updateTime: Date.now(), origQty: p.quantity, ...p }; orders.push(o); calls.push({ m: 'placeStop', ...p, id: o.orderId }); return clone(o); },
        async placeMarket(p) { const px = typeof price === 'function' ? price() : price; const o = { orderId: `M${++seq}`, type: 'MARKET', status: 'FILLED', executedQty: p.quantity, origQty: p.quantity, avgPrice: px, price: px, commission: 0, ...p }; orders.push(o); calls.push({ m: 'placeMarket', ...p, id: o.orderId }); return clone(o); },
    };
}

// ── DCA-20 / DCA-13 ─────────────────────────────────────────────────────────
test('DCA-20: TP/SL/safety round away from average/deviation on a coarse tick (long and short)', async () => {
    // tick 1: long avg 100, TP 100.4 -> must round UP to 101 (never 100 = at average);
    // SL 99.6 -> DOWN to 99; safety trigger 95.4 -> DOWN to 95 (at/beyond deviation).
    const broker = makeBroker([], { tickSize: 1 });
    const bot = makeBot(); const deal = makeDeal({ takeProfitPrice: 100.4, stopLossPrice: 99.6 });
    const fake = installFakes({ bot, deal, broker });
    try {
        const filters = await broker.getFilters();
        await dcaBot.__test.placeTpOrder(fake.state.bot, fake.state.deal, broker, filters);
        await dcaBot.__test.placeSlOrder(fake.state.bot, fake.state.deal, broker, filters);
        assert.equal(broker.calls.find((c) => c.m === 'placeLimit').price, 101);
        assert.equal(broker.calls.find((c) => c.m === 'placeStop').stopPrice, 99);
        const safety = await dcaBot.__test.placeSafetyOrder(fake.state.bot, fake.state.deal, broker, filters, 1);
        assert.equal(safety.price, 95, 'long safety 95.0 exact; deviation 5% from 100');
    } finally { fake.restore(); }
    // Short mirror: TP 99.6 -> DOWN 99, SL 100.4 -> UP 101, safety 105 -> 105.
    const broker2 = makeBroker([], { tickSize: 1 });
    const bot2 = makeBot({ direction: 'short' }); const deal2 = makeDeal({ direction: 'short', takeProfitPrice: 99.6, stopLossPrice: 100.4 });
    const fake2 = installFakes({ bot: bot2, deal: deal2, broker: broker2 });
    try {
        const filters = await broker2.getFilters();
        await dcaBot.__test.placeTpOrder(fake2.state.bot, fake2.state.deal, broker2, filters);
        await dcaBot.__test.placeSlOrder(fake2.state.bot, fake2.state.deal, broker2, filters);
        assert.equal(broker2.calls.find((c) => c.m === 'placeLimit').price, 99);
        assert.equal(broker2.calls.find((c) => c.m === 'placeStop').stopPrice, 101);
    } finally { fake2.restore(); }
});

test('DCA-13: invalid TP price surfaces a persistent placement error instead of silent null retry', async () => {
    const broker = makeBroker([], { tickSize: 1 });
    const bot = makeBot({ takeProfitPct: 0.1 });
    const deal = makeDeal({ takeProfitPrice: 0, slOrderId: 'sl1' });
    const fake = installFakes({ bot, deal, broker });
    try {
        const filters = await broker.getFilters();
        await assert.rejects(() => dcaBot.__test.placeTpOrder(fake.state.bot, fake.state.deal, broker, filters), /take-profit/i);
        assert.ok(fake.state.deal.placementError?.message, 'placement error persisted on deal');
    } finally { fake.restore(); }
});

test('DCA-13: route rejects ladder whose total notional exceeds the hard ceiling', () => {
    assert.throws(() => dcaRoutes.parseConfig({ symbol: 'BTCUSDT', venue: 'binance', exchangeAccount: 'demo:paper', direction: 'long', baseOrderSize: 1e8, safetyOrderSize: 1e8, safetyOrderSizeScale: 2, maxSafetyOrders: 5, priceDeviationPct: 1, priceDeviationScale: 1, takeProfitPct: 1, stopLossPct: 0, leverage: 1 }), /ladder|notional|ceiling|too large/i);
});

// ── DCA-26 / DCA-30 ─────────────────────────────────────────────────────────
test('DCA-26: stored nextDealAt is authoritative — fresh start does not bypass cooldown', async () => {
    const broker = makeBroker([]);
    const future = Date.now() + 10 * 60000;
    const bot = makeBot({ nextDealAt: new Date(future) });
    const fake = installFakes({ bot, deal: null, broker });
    try {
        const r = await dcaBot.__test.pollBotUnlocked(fake.state.bot, Date.now(), { freshStart: true });
        assert.equal(r.cooldown, true);
        assert.equal(broker.calls.filter((c) => c.m === 'placeMarket').length, 0, 'no deal opened during cooldown');
        assert.equal(new Date(fake.state.bot.nextDealAt).getTime(), future, 'UI field equals engine earliest open');
    } finally { fake.restore(); }
});

test('DCA-30: indicator start returns waiting_trigger outcome and stamps lastStartedAt', async () => {
    const broker = makeBroker([]);
    const bot = makeBot({ status: 'stopped', entryTrigger: 'indicator', entryTimeframe: '15m', entryConditions: [{ type: 'RSI', params: { period: 14, value: 30 } }] });
    const fake = installFakes({ bot, deal: null, broker });
    dcaBot.setTriggerEvaluator(async () => ({ matched: false, detail: 'RSI 55' }));
    try {
        const r = await dcaBot.startBot('u1', 'b1');
        assert.equal(r.ok, true);
        assert.equal(r.outcome, 'waiting_trigger');
        assert.ok(fake.state.bot.lastStartedAt, 'lastStartedAt stamped');
        assert.equal(fake.state.bot.status, 'running', 'waiting bot persists running');
    } finally { fake.restore(); }
});

test('DCA-30: first-poll failure keeps bot in error state with logs/config (not deleted, not thrown away)', async () => {
    const broker = makeBroker([]);
    broker.placeMarket = async () => { throw new Error('exchange rejected base order'); };
    broker.getOrderByClientId = async () => null;
    const bot = makeBot({ status: 'stopped' });
    const fake = installFakes({ bot, deal: null, broker });
    try {
        const r = await dcaBot.startBot('u1', 'b1');
        assert.equal(r.ok, false);
        assert.equal(r.outcome, 'error');
        assert.match(r.error, /rejected|reconciled/);
        assert.equal(fake.state.bot.status, 'error');
        assert.ok(fake.state.bot.lastError, 'error persisted for inspection/retry');
    } finally { fake.restore(); }
});

// ── DCA-09 gap catch-up ─────────────────────────────────────────────────────
test('DCA-09: gap through safety levels 2 and 3 catches up in order at market, average/TP reflect all fills', async () => {
    // Base 1 @100, safety1 50/95=0.5263 filled. Price gaps to 80, crossing
    // L2 trigger 90.25 and L3 trigger 85.7375. Catch-up buys 50/80=0.625 each.
    // Total qty 1+0.5263+0.625+0.625=2.7763, cost 100+50+50+50=250, avg 90.03.
    const orders = [
        { orderId: 'tp1', status: 'NEW', executedQty: 0, origQty: 1.526, price: 101, updateTime: 1 },
        { orderId: 'sl1', status: 'NEW', executedQty: 0, origQty: 1.526, price: 96, updateTime: 1 },
    ];
    const broker = makeBroker(orders, { price: 80 });
    const bot = makeBot({ safetyOrderSizeScale: 1 });
    const deal = makeDeal({
        safetyOrdersFilled: 1,
        safetyOrders: [{ orderId: 's1', price: 95, qty: 50 / 95, level: 1, commission: 0 }],
        totalQty: 1 + 50 / 95, averageEntryPrice: 150 / (1 + 50 / 95),
        tpOrderId: 'tp1', slOrderId: 'sl1',
    });
    const fake = installFakes({ bot, deal, broker });
    try {
        await dcaBot.__test.pollBotUnlocked(fake.state.bot, Date.now());
        const d = fake.state.deal;
        assert.equal(d.safetyOrdersFilled, 3);
        assert.equal(d.safetyOrders.length, 3);
        assert.deepEqual(d.safetyOrders.map((x) => x.level), [1, 2, 3]);
        assert.ok(Math.abs(d.totalQty - (1 + 50 / 95 + 0.625 + 0.625)) < 1e-9, `qty ${d.totalQty}`);
        assert.ok(Math.abs(d.averageEntryPrice - 250 / (1 + 50 / 95 + 1.25)) < 1e-6, `avg ${d.averageEntryPrice}`);
        const markets = broker.calls.filter((c) => c.m === 'placeMarket');
        assert.equal(markets.length, 2, 'two catch-up market orders');
        assert.ok(markets.every((c) => c.positionSide === 'LONG' && c.ownerId === 'dca:d1'));
        assert.ok(d.tpOrderId && d.tpOrderId !== 'tp1', 'TP re-armed for enlarged remainder');
    } finally { fake.restore(); }
});

// ── DCA-14 affordability ────────────────────────────────────────────────────
test('DCA-14: start refused when full ladder unaffordable; explicit override allows; leverage failure aborts', async () => {
    // Ladder 100+50+75+112.5=337.5 notional, margin+fees ≈338.18 at 1x demo.
    const broker = makeBroker([], { balance: 100 });
    const fake = installFakes({ bot: makeBot({ status: 'stopped' }), deal: null, broker });
    try {
        await assert.rejects(() => dcaBot.startBot('u1', 'b1'), /Not enough available balance/);
        assert.equal(broker.calls.filter((c) => c.m === 'placeMarket').length, 0);
    } finally { fake.restore(); }
    const broker2 = makeBroker([], { balance: 100 });
    const fake2 = installFakes({ bot: makeBot({ status: 'stopped', allowUnderfunded: true }), deal: null, broker: broker2 });
    try {
        const r = await dcaBot.startBot('u1', 'b1');
        assert.equal(r.outcome, 'deal_opened', 'explicit override starts underfunded');
    } finally { fake2.restore(); }
    const broker3 = makeBroker([]);
    broker3.setLeverage = async () => { throw new Error('leverage bracket exceeded'); };
    const fake3 = installFakes({ bot: makeBot({ status: 'stopped' }), deal: null, broker: broker3 });
    try {
        const r = await dcaBot.startBot('u1', 'b1');
        assert.equal(r.ok, false);
        assert.match(r.error, /leverage/i);
        assert.equal(broker3.calls.filter((c) => c.m === 'placeMarket').length, 0, 'no base order when leverage cannot be set');
    } finally { fake3.restore(); }
    const preview = dcaBot.__test.previewDca({ direction: 'long', baseOrderSize: 100, safetyOrderSize: 50, safetyOrderSizeScale: 1, maxSafetyOrders: 2, priceDeviationPct: 5, priceDeviationScale: 1, takeProfitPct: 3, stopLossPct: 2, leverage: 2, exchangeAccount: 'demo:paper' }, 100);
    assert.ok(Math.abs(preview.marginRequired - 100.4) < 1e-9, `margin ${preview.marginRequired}`); // 200/2 + 200*0.001*2 fees
    assert.ok(preview.liquidationEstimate > 0);
});

// ── DCA-15 net TP + funding ─────────────────────────────────────────────────
test('DCA-15: net TP grosses up for entry fees + exit fee (hand-calculated long/short); funding in PnL', async () => {
    // Long: (100*1.01 + 0.1)/0.999 = 101.2012; Short: (100*0.99 - 0.1)/1.001 = 98.8012
    assert.ok(Math.abs(dcaBot.takeProfitPrice(100, 'long', 1, { net: true, feeRate: 0.001, feesPerQty: 0.1 }) - 101.1 / 0.999) < 1e-9);
    assert.ok(Math.abs(dcaBot.takeProfitPrice(100, 'short', 1, { net: true, feeRate: 0.001, feesPerQty: 0.1 }) - 98.9 / 1.001) < 1e-9);
    assert.equal(dcaBot.takeProfitPrice(100, 'long', 1), 101, 'gross mode unchanged');
    const orders = [{ orderId: 'tp1', status: 'FILLED', executedQty: 1, origQty: 1, avgPrice: 103, price: 103, commission: 0, updateTime: 5000 }];
    const broker = makeBroker(orders);
    broker.getFunding = async () => ({ paid: 0.25, received: -0.25, entries: 1 });
    const deal = makeDeal({ tpOrderId: 'tp1', fees: 0.1, openedAt: new Date(Date.now() - 86400000) });
    const fake = installFakes({ bot: makeBot(), deal, broker });
    try {
        await dcaBot.__test.pollBotUnlocked(fake.state.bot, Date.now());
        assert.equal(fake.state.deal.status, 'completed');
        assert.ok(Math.abs(fake.state.deal.realizedPnl - 2.65) < 1e-9, `pnl ${fake.state.deal.realizedPnl}`); // 3 gross - 0.1 fees - 0.25 funding
        assert.equal(fake.state.deal.fundingFees, 0.25);
    } finally { fake.restore(); }
});

// ── DCA-17 external close reconciliation ────────────────────────────────────
test('DCA-17: flat position with real fills reconciles as external close (not cancelled), stats+cooldown applied', async () => {
    const broker = makeBroker([], { price: 90 });
    broker.getPosition = async () => ({ size: 0, legs: [] });
    const deal = makeDeal({ tpOrderId: 'tpGone', slOrderId: 'slGone' });
    const fake = installFakes({ bot: makeBot(), deal, broker });
    try {
        const r = await dcaBot.closeDealNow('u1', 'b1');
        assert.equal(r.deal.status, 'completed');
        assert.equal(r.deal.closeReason, 'external');
        assert.equal(r.deal.exitEstimated, true);
        assert.ok(Math.abs(r.deal.realizedPnl - -10) < 1e-9, `pnl ${r.deal.realizedPnl}`); // exit 90 vs avg 100, qty 1
        assert.equal(fake.state.bot.closedDeals, 1);
        assert.ok(fake.state.bot.nextDealAt, 'cooldown set');
    } finally { fake.restore(); }
    // Venue TP fill evidence wins over mark estimate.
    const orders = [{ orderId: 'tp1', status: 'FILLED', executedQty: 1, origQty: 1, avgPrice: 103, price: 103, commission: 0.05, updateTime: 5000 }];
    const broker2 = makeBroker(orders, { price: 90 });
    broker2.getPosition = async () => ({ size: 0, legs: [] });
    const fake2 = installFakes({ bot: makeBot(), deal: makeDeal({ tpOrderId: 'tp1' }), broker: broker2 });
    try {
        const r = await dcaBot.closeDealNow('u1', 'b1');
        assert.equal(r.deal.closeReason, 'TP');
        assert.ok(Math.abs(r.deal.realizedPnl - 2.95) < 1e-9, `pnl ${r.deal.realizedPnl}`);
    } finally { fake2.restore(); }
});

// ── DCA-18 races ────────────────────────────────────────────────────────────
test('DCA-18: active slot index exists, start claims slot, stale deal write rejected, duplicates surfaced, leader lock', async () => {
    const { DcaBot: DcaBotModel, DcaDeal: DcaDealModel } = require('../models');
    assert.ok(DcaBotModel.schema.indexes().some(([f, o]) => f.activeSlot === 1 && o.unique), 'unique activeSlot index');
    const broker = makeBroker([]);
    const fake = installFakes({ bot: makeBot({ status: 'stopped', entryTrigger: 'indicator', entryConditions: [{ type: 'RSI', params: { period: 14, value: 30 } }] }), deal: null, broker });
    dcaBot.setTriggerEvaluator(async () => ({ matched: false, detail: 'RSI 55' }));
    try {
        await dcaBot.startBot('u1', 'b1');
        assert.equal(fake.state.bot.activeSlot, 'u1:BTCUSDT:demo:paper');
    } finally { fake.restore(); }
    const fake2 = installFakes({ bot: makeBot(), deal: makeDeal({ dealVersion: 5 }), broker: makeBroker([]) });
    try {
        await assert.rejects(() => dcaBot.__test.saveDeal({ ...fake2.state.deal, dealVersion: 3 }), /concurrently/);
        const origFind = DcaDealModel.find;
        DcaDealModel.find = () => ({ lean: async () => [{ _id: 'd1' }, { _id: 'd2' }] });
        try {
            const dup = await dcaBot.__test.detectDuplicateDeals(fake2.state.bot);
            assert.equal(dup.length, 2);
            assert.equal(fake2.state.bot.health.state, 'error');
        } finally { DcaDealModel.find = origFind; }
    } finally { fake2.restore(); }
    const heldByOther = { findOneAndUpdate: () => ({ lean: async () => ({ owner: 'other-instance' }) }) };
    assert.equal(await dcaBot.__test.acquireLeaderLock(Date.now(), heldByOther, true), false);
    const heldByMe = { findOneAndUpdate: (q, u) => ({ lean: async () => ({ owner: u.$set.owner }) }) };
    assert.equal(await dcaBot.__test.acquireLeaderLock(Date.now(), heldByMe, true), true);
});

// ── DCA-23 trigger candle identity ──────────────────────────────────────────
test('DCA-23: stale closed candle never re-evaluates or fires an edge; new candle does', async () => {
    const broker = makeBroker([]);
    const bot = makeBot({ entryTrigger: 'indicator', entryTimeframe: '15m', entryConditions: [{ type: 'RSI', params: { period: 14, value: 30 } }] });
    const fake = installFakes({ bot, deal: null, broker });
    const T = 1767225600000;
    try {
        dcaBot.setTriggerEvaluator(async () => ({ matched: false, detail: 'RSI 55', closedCandleTs: T }));
        let r = await dcaBot.evaluateEntryTrigger(fake.state.bot, T + 900000);
        assert.equal(r.current, false);
        // Wall clock advanced a bucket but candle feed still shows candle T,
        // now reporting true — must NOT fire (same candle data).
        dcaBot.setTriggerEvaluator(async () => ({ matched: true, detail: 'RSI 25', closedCandleTs: T }));
        r = await dcaBot.evaluateEntryTrigger(fake.state.bot, T + 1800000);
        assert.equal(r.transition, false);
        assert.equal(r.current, false, 'stale candle result discarded');
        dcaBot.setTriggerEvaluator(async () => ({ matched: true, detail: 'RSI 25', closedCandleTs: T + 900000 }));
        r = await dcaBot.evaluateEntryTrigger(fake.state.bot, T + 1800000);
        assert.equal(r.transition, true, 'new closed candle fires the edge exactly once');
    } finally { fake.restore(); }
});

// ── DCA-27 explicit hedge leg ───────────────────────────────────────────────
test('DCA-27: inconsistent explicit positionSide rejected before sending; consistent leg sent in hedge mode', async () => {
    const brokerLib = require('../botBroker');
    const binanceApi = require('../binance');
    assert.throws(() => brokerLib.__test.resolvePositionSide({ side: 'sell', reduceOnly: true, positionSide: 'SHORT' }), /inconsistent/);
    assert.equal(brokerLib.__test.resolvePositionSide({ side: 'sell', reduceOnly: true, positionSide: 'LONG' }), 'LONG');
    const origSigned = binanceApi.signedRequest;
    const origFilters = binanceApi.getExchangeFilters;
    const calls = [];
    binanceApi.getExchangeFilters = async () => ({ stepSize: 0.001, minQty: 0.001, tickSize: 0.01, minNotional: 0 });
    binanceApi.signedRequest = async (args) => {
        calls.push(args);
        if (args.path === '/fapi/v1/positionSide/dual') return { ok: true, status: 200, data: { dualSidePosition: true } };
        return { ok: true, status: 200, data: { orderId: 7, status: 'NEW', price: '95', origQty: '1', executedQty: '0' } };
    };
    try {
        const broker = brokerLib.__test.makeBinanceBroker({ apiKey: `dca27-${Date.now()}`, apiSecret: 'x' });
        await assert.rejects(() => broker.placeLimit({ symbol: 'BTCUSDT', side: 'buy', price: 95, quantity: 1, positionSide: 'SHORT' }), /inconsistent/);
        assert.equal(calls.some((c) => c.path === '/fapi/v1/order'), false, 'nothing sent on inconsistent leg');
        await broker.placeLimit({ symbol: 'BTCUSDT', side: 'buy', price: 95, quantity: 1, positionSide: 'LONG' });
        const sent = calls.find((c) => c.path === '/fapi/v1/order');
        assert.equal(sent.params.positionSide, 'LONG');
        assert.equal(sent.params.reduceOnly, undefined, 'hedge mode sends no reduceOnly');
    } finally { binanceApi.signedRequest = origSigned; binanceApi.getExchangeFilters = origFilters; }
});

// ── DCA-28 health + notifications ───────────────────────────────────────────
test('DCA-28: unprotected deal sets persistent health + one notification until protection re-arms', async () => {
    const orders = [{ orderId: 'sl1', status: 'NEW', executedQty: 0, origQty: 1, price: 98, updateTime: 1 }];
    const broker = makeBroker(orders);
    const origLimit = broker.placeLimit;
    broker.placeLimit = async (p) => { if (p.reduceOnly) throw new Error('exchange rejected TP'); return origLimit(p); };
    const deal = makeDeal({ tpOrderId: '', slOrderId: 'sl1' });
    const fake = installFakes({ bot: makeBot(), deal, broker });
    try {
        await dcaBot.__test.pollBotUnlocked(fake.state.bot, Date.now());
        assert.equal(fake.state.bot.health.state, 'unprotected');
        const healthNotes = fake.state.notifications.filter((n) => /unprotected/i.test(n.title));
        assert.equal(healthNotes.length, 1);
        await dcaBot.__test.pollBotUnlocked(fake.state.bot, Date.now());
        assert.equal(fake.state.notifications.filter((n) => /unprotected/i.test(n.title)).length, 1, 'no repeat spam while condition persists');
        broker.placeLimit = origLimit;
        await dcaBot.__test.pollBotUnlocked(fake.state.bot, Date.now());
        assert.equal(fake.state.bot.health.state, 'ok', 'health clears only when protection actually re-arms');
        assert.ok(fake.state.notifications.some((n) => /recovered/i.test(n.title)));
    } finally { fake.restore(); }
});

// ── DCA-21 demo owner positions / MTM / liquidation ─────────────────────────
test('DCA-21: demo positions are owner-scoped, MTM constrains margin, liquidation stops out', async () => {
    const { DemoAccount } = require('../models');
    const brokerLib = require('../botBroker');
    const binanceApi = require('../binance');
    const demoBroker = require('../demo_broker');
    const orig = { findOne: DemoAccount.findOne, create: DemoAccount.create, updateOne: DemoAccount.updateOne, price: demoBroker.getPrice, filters: binanceApi.getExchangeFilters };
    const accounts = {};
    const clone = (v) => JSON.parse(JSON.stringify(v));
    DemoAccount.findOne = async (q) => (accounts[q.userId] ? clone(accounts[q.userId]) : null);
    DemoAccount.create = async (doc) => { accounts[doc.userId] = clone(doc); return clone(doc); };
    DemoAccount.updateOne = async (q, u) => { accounts[q.userId] = { ...(accounts[q.userId] || { userId: q.userId }), ...clone(u.$set || {}) }; return { modifiedCount: 1 }; };
    let price = 100;
    demoBroker.getPrice = async () => price;
    binanceApi.getExchangeFilters = async () => ({ stepSize: 0.001, tickSize: 0.01, minQty: 0.001, minNotional: 0 });
    try {
        const broker = brokerLib.__test.makeDemoDcaBroker('dca21-user');
        await broker.placeMarket({ symbol: 'BTCUSDT', side: 'buy', quantity: 0.01, ownerId: 'dca:dealA' });
        await broker.placeMarket({ symbol: 'BTCUSDT', side: 'buy', quantity: 0.01, ownerId: 'grid:botB' });
        await broker.placeMarket({ symbol: 'BTCUSDT', side: 'sell', quantity: 0.01, reduceOnly: true, ownerId: 'dca:dealA' });
        assert.equal((await broker.getPosition('BTCUSDT', 'dca:dealA')).size, 0, 'owner A flat');
        assert.ok(Math.abs((await broker.getPosition('BTCUSDT', 'grid:botB')).size - 0.01) < 1e-9, 'owner B inventory untouched');
        await assert.rejects(
            () => broker.placeMarket({ symbol: 'BTCUSDT', side: 'sell', quantity: 0.01, reduceOnly: true, ownerId: 'dca:dealA' }),
            /No open Scanr Demo position/,
            'owner A cannot consume owner B inventory',
        );
        // MTM: DCA-45 fill @100.01 (mark+1bp), fee 0.10001 → quote 9999.89999;
        // price 90 → upnl -10.01, used margin 100.01 → available 9889.87999.
        const b2 = brokerLib.__test.makeDemoDcaBroker('dca21-mtm');
        price = 100;
        await b2.placeMarket({ symbol: 'BTCUSDT', side: 'buy', quantity: 1, ownerId: 'dca:x' });
        price = 90;
        assert.ok(Math.abs((await b2.getAvailableBalance()) - 9889.87999) < 1e-6, `mtm available ${await b2.getAvailableBalance()}`);
        // Liquidation: 10x, long 1 @100.01 (margin 10.001), price 91 → stop-out.
        const b3 = brokerLib.__test.makeDemoDcaBroker('dca21-liq');
        price = 100;
        await b3.setLeverage('BTCUSDT', 10);
        await b3.placeMarket({ symbol: 'BTCUSDT', side: 'buy', quantity: 1, ownerId: 'dca:liq' });
        price = 91;
        const pos = await b3.getPosition('BTCUSDT', 'dca:liq');
        assert.equal(pos.size, 0, 'liquidated flat');
        assert.equal(pos.liquidated.length, 1);
        const bal = await b3.getBalance();
        assert.ok(Math.abs(bal - (10000 - 0.10001 - 9.0009 - 0.0910091)) < 1e-6, `balance after liquidation ${bal}`); // entry fee + liq loss (100.01*0.09) + liq fee (91.0091*0.001)
    } finally {
        DemoAccount.findOne = orig.findOne; DemoAccount.create = orig.create; DemoAccount.updateOne = orig.updateOne;
        demoBroker.getPrice = orig.price; binanceApi.getExchangeFilters = orig.filters;
    }
});

// ── DCA-24 journal mirroring ────────────────────────────────────────────────
test('DCA-24: journal sync has no window cliff, uses deal snapshot after bot deletion, propagates corrections', async () => {
    const models = require('../models');
    const journalBot = require('../journal_bot');
    const orig = {
        jtFindOne: models.JournalTrade.findOne, jtUpdate: models.JournalTrade.findOneAndUpdate, jtUpdateOne: models.JournalTrade.updateOne,
        jtFind: models.JournalTrade.find, jdFind: models.JournalDismissal.find,
        jdExists: models.JournalDismissal.exists, dealFind: models.DcaDeal.find, botFind: models.DcaBot.find, gridFind: models.GridFill.find,
    };
    const journalDocs = new Map();
    const deal = {
        _id: 'dealOld', dcaBotId: 'goneBot', userId: 'u1', symbol: 'BTCUSDT', direction: 'long', status: 'completed',
        baseOrderQty: 1, baseOrderPrice: 100, safetyOrders: [{ level: 1, qty: 0.5, price: 95 }], safetyOrdersFilled: 1,
        averageEntryPrice: 98.333, totalQty: 1.5, closedQty: 1.5, exitPrice: 103, realizedPnl: 5, fees: 0.2, fundingFees: 0.1,
        closeReason: 'TP', openedAt: new Date(Date.now() - 31 * 86400000), closedAt: new Date(Date.now() - 30 * 86400000),
        exchangeAccount: 'demo:paper', leverage: 5, entryTimeframe: '15m', botName: 'Old Bot', baseOrderId: 'b1',
        takeProfitPrice: 101, stopLossPrice: 96,
    };
    const chain = (rows) => ({ sort: () => chain(rows), limit: () => chain(rows), select: () => chain(rows), lean: async () => rows });
    models.JournalTrade.findOne = async (q) => journalDocs.get(q.botTradeId) || null;
    models.JournalTrade.findOneAndUpdate = async (q, u) => {
        const doc = { ...u.$setOnInsert, entryChart: { candles: [1] }, exitChart: { candles: [1] } };
        journalDocs.set(q.botTradeId, doc);
        return doc;
    };
    models.JournalTrade.updateOne = async (q, u) => { Object.assign(journalDocs.get(q.botTradeId), u.$set); return { modifiedCount: 1 }; };
    models.JournalDismissal.exists = async () => null;
    models.JournalDismissal.find = () => chain([]);
    models.JournalTrade.find = () => chain([...journalDocs.values()]);
    models.DcaDeal.find = () => chain([deal]);
    models.DcaBot.find = () => chain([]); // bot deleted
    models.GridFill.find = () => chain([]);
    try {
        const r1 = await journalBot.syncDerivedBotJournal('u1');
        assert.equal(r1.created, 1, '30-day-old deal journalled (no 14-day cliff)');
        const doc = journalDocs.get('dca:dealOld');
        assert.equal(doc.venue, 'demo', 'snapshot account, not live default');
        assert.equal(doc.leverage, 5);
        assert.equal(doc.timeframe, '15m');
        assert.equal(doc.setup, 'DCA · Old Bot');
        assert.ok(Math.abs(doc.fees - 0.3) < 1e-9, 'fees include funding');
        assert.match(doc.notes, /safety 1: 0\.5 @ 95/);
        deal.realizedPnl = 4.5; // correction
        const r2 = await journalBot.syncDerivedBotJournal('u1');
        assert.equal(r2.updated, 1, 'correction propagated');
        assert.equal(journalDocs.get('dca:dealOld').pnl, 4.5);
    } finally {
        models.JournalTrade.findOne = orig.jtFindOne; models.JournalTrade.findOneAndUpdate = orig.jtUpdate; models.JournalTrade.updateOne = orig.jtUpdateOne;
        models.JournalTrade.find = orig.jtFind; models.JournalDismissal.find = orig.jdFind;
        models.JournalDismissal.exists = orig.jdExists; models.DcaDeal.find = orig.dealFind; models.DcaBot.find = orig.botFind; models.GridFill.find = orig.gridFind;
    }
});

// ── DCA-25 frontend quick-deploy ────────────────────────────────────────────
test('DCA-25: deploy outcome message reflects actual response; currency/stale/symbol helpers venue-correct', async () => {
    const { pathToFileURL } = require('url');
    const path = require('path');
    const fs = require('fs');
    const u = await import(pathToFileURL(path.join(__dirname, '..', '..', 'frontend', 'src', 'utils', 'dcaDeploy.js')).href);
    assert.equal(u.currencyForVenue('oanda'), 'USD');
    assert.equal(u.currencyForVenue('binance'), 'USDT');
    assert.match(u.deployOutcomeMessage({ outcome: 'waiting_trigger', bot: { symbol: 'EUR_USD', exchangeAccount: 'demo:paper' } }), /Scanr Demo.*waiting for the entry trigger.*no deal opened/);
    assert.match(u.deployOutcomeMessage({ outcome: 'deal_opened', bot: { symbol: 'BTCUSDT', exchangeAccount: 'binance:mainnet' }, activeDeal: { pendingSafety: { level: 1 } } }), /Binance Live.*deal opened.*safety order resting/);
    assert.match(u.deployOutcomeMessage({ outcome: 'cooldown', bot: { symbol: 'BTCUSDT', exchangeAccount: 'demo:paper' }, nextDealAt: new Date(0).toISOString() }), /cooldown/);
    assert.equal(u.priceIsStale(Date.now() - 60000, Date.now(), false), true);
    assert.equal(u.priceIsStale(Date.now() - 60000, Date.now(), true), false, 'manual price marked, not stale-blocked');
    assert.equal(u.symbolValidForVenue('EUR_USD', 'oanda'), true);
    assert.equal(u.symbolValidForVenue('BTCUSDT', 'oanda'), false);
    const modalSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'src', 'components', 'bots', 'DcaGridBots.jsx'), 'utf8');
    assert.match(modalSrc, /api\.get\(`\/api\/market\/tickers/, 'OANDA preview price fetched');
    assert.match(modalSrc, /deployOutcomeMessage\(res/, 'success message from response');
    assert.doesNotMatch(modalSrc, /base order filled and safety ladder armed/, 'no assumed-fill toast');
});
