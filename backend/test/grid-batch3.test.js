'use strict';

// Batch 3 GRID High regressions: GRID-05..13,19,24,30..35,37,39,45.
// Fakes/mocks only — no network, no live orders, no database.
const test = require('node:test');
const assert = require('node:assert/strict');
const { GridBot, GridLevel, GridFill, BotLog, DcaBot, DemoAccount } = require('../models');
const gridBot = require('../gridBot');
const spotGrid = require('../spotGrid');
const brokerLib = require('../botBroker');
const oanda = require('../oanda');
const { recordGridFill } = require('../utils/gridFillRecord');

const FILTERS = { tickSize: 0.01, stepSize: 0.001, minQty: 0.001, minNotional: 5 };
function chain(value) {
    const p = Promise.resolve(value);
    const q = { sort: () => q, select: () => q, limit: () => q, lean: async () => value, then: (r, j) => p.then(r, j), catch: (j) => p.catch(j) };
    return q;
}
function installFakes({ bot, levels }) {
    const orig = {
        gbFindOne: GridBot.findOne, gbFindById: GridBot.findById, gbUpdateOne: GridBot.updateOne,
        glFind: GridLevel.find, glUpdateOne: GridLevel.updateOne, glDeleteMany: GridLevel.deleteMany, glInsertMany: GridLevel.insertMany,
        gfFindOne: GridFill.findOne, gfCreate: GridFill.create, logCreate: BotLog.create, dcaFindOne: DcaBot.findOne,
    };
    const state = { bot, levels, logs: [], fills: [] };
    DcaBot.findOne = () => chain(null);
    GridBot.findOne = () => chain(state.bot);
    GridBot.findById = () => chain(state.bot);
    GridBot.updateOne = async (f, u) => { Object.assign(state.bot, u.$set || u); return { modifiedCount: 1 }; };
    GridLevel.find = () => chain(state.levels);
    GridLevel.updateOne = async (f, u) => { const l = state.levels.find((x) => String(x._id) === String(f._id)); if (l) Object.assign(l, u.$set || u); return { modifiedCount: l ? 1 : 0 }; };
    GridLevel.deleteMany = async () => ({ deletedCount: 0 });
    GridLevel.insertMany = async (docs) => { state.levels = docs.map((d, i) => ({ _id: `nl${i}`, ...d })); return state.levels; };
    GridFill.findOne = async (f) => state.fills.find((x) => x.gridBotId === f.gridBotId && x.orderId === f.orderId) || null;
    GridFill.create = async (doc) => { state.fills.push(doc); return doc; };
    BotLog.create = async (doc) => { state.logs.push(doc); return doc; };
    return {
        state,
        restore() {
            GridBot.findOne = orig.gbFindOne; GridBot.findById = orig.gbFindById; GridBot.updateOne = orig.gbUpdateOne;
            GridLevel.find = orig.glFind; GridLevel.updateOne = orig.glUpdateOne; GridLevel.deleteMany = orig.glDeleteMany; GridLevel.insertMany = orig.glInsertMany;
            GridFill.findOne = orig.gfFindOne; GridFill.create = orig.gfCreate; BotLog.create = orig.logCreate; DcaBot.findOne = orig.dcaFindOne;
        },
    };
}
const classicBot = (over = {}) => ({ _id: 'c1', userId: 'u1', symbol: 'BTCUSDT', venue: 'binance', exchangeAccount: 'binance:mainnet', direction: 'long', status: 'running', gridCount: 3, lowerPrice: 90, upperPrice: 110, gridMode: 'arithmetic', investmentAmount: 300, leverage: 1, trailingUp: false, trailingDown: false, takeProfitEnabled: false, stopLossEnabled: false, autoCloseEnabled: false, realizedProfit: 0, totalFees: 0, completedCycles: 0, ...over });
const spotBot = (over = {}) => ({ _id: 'g1', userId: 'u1', symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', spotGrid: true, status: 'running', venue: 'binance', exchangeAccount: 'binance:mainnet', direction: 'neutral', gridCount: 3, lowerPrice: 90, upperPrice: 110, gridMode: 'arithmetic', investmentAmount: 300, feeRate: 0.001, fundingMode: 'quote', autoTopUpFees: false, trailingUp: false, trailingDown: false, takeProfitEnabled: false, stopLossEnabled: false, autoCloseEnabled: false, realizedProfit: 0, totalFees: 0, completedCycles: 0, quoteBudget: 150, pnlHistory: [], entryFills: [], ...over });
const lvl = (i, price, over = {}) => ({ _id: `lv${i}`, gridBotId: 'x', levelIndex: i, price, side: '', orderId: null, clientId: '', status: 'empty', qty: 0, sourceLevel: null, lotQty: 0, lotPrice: 0, lotAt: null, pendingExit: false, pendingExitPolls: 0, pendingBuybackQty: 0, ...over });
function broker(over = {}) {
    const calls = [];
    return {
        calls,
        async getFilters() { return FILTERS; },
        async getPrice() { return 100; },
        async getAvailableBalance() { return 100000; },
        async getPosition() { return { size: 0 }; },
        async cancelOrder(_s, id) { calls.push(['cancel', String(id)]); return { ok: true, orderId: String(id) }; },
        async placeLimit(p) { calls.push(['placeLimit', p]); return { orderId: `L${calls.length}`, status: 'NEW', origQty: p.quantity }; },
        async placeMarket(p) { calls.push(['placeMarket', p]); return { orderId: 'M1', status: 'FILLED', executedQty: p.quantity, avgPrice: 100 }; },
        async getOrder(_s, id) { return { orderId: String(id), status: 'NEW', executedQty: 0, origQty: 0 }; },
        async getOpenOrders() { return [{ orderId: 'live-1' }]; },
        ...over,
    };
}

test('GRID-08: recordGridFill is insert-first idempotent and never swallows errors', async () => {
    const rows = [];
    const Fake = {
        findOne: async (f) => rows.find((r) => r.orderId === f.orderId) || null,
        create: async (doc) => { rows.push(doc); return doc; },
    };
    const a = await recordGridFill(Fake, { gridBotId: 'g', orderId: '42' });
    const b = await recordGridFill(Fake, { gridBotId: 'g', orderId: '42' });
    assert.equal(a.created, true); assert.equal(b.created, false); assert.equal(rows.length, 1);
    const Boom = { findOne: async () => null, create: async () => { throw new Error('db down'); } };
    await assert.rejects(() => recordGridFill(Boom, { gridBotId: 'g', orderId: '43' }), /db down/);
});

test('GRID-11: tick-rounded collapse and TP collapse are rejected before placement (classic + spot)', () => {
    // Range 100.00-100.02 with 5 levels, tick 0.01 → duplicate rounded levels.
    assert.throws(() => gridBot.__test.validateGridSetup(
        classicBot({ lowerPrice: 100, upperPrice: 100.02, gridCount: 5, investmentAmount: 10000 }), FILTERS, 100.01),
    /collapse|below one tick/);
    assert.throws(() => spotGrid.validateSpotSetup(
        spotBot({ lowerPrice: 100, upperPrice: 100.02, gridCount: 5, investmentAmount: 10000 }), FILTERS, 100.01),
    /collapse|below one tick/);
    // TP at 110.004 rounds to 110.00 = upper → inside range.
    assert.throws(() => gridBot.__test.validateGridSetup(
        classicBot({ takeProfitEnabled: true, takeProfitPrice: 110.004 }), FILTERS, 100),
    /collapses into the grid range/);
    // maxQty enforced on final qty.
    assert.throws(() => gridBot.__test.validateGridSetup(
        classicBot({ investmentAmount: 300000 }), { ...FILTERS, maxQty: 1 }, 100),
    /maximum quantity/);
});

test('GRID-09: classic close-all reduces lots FIFO by EXECUTED qty only; residual stays', async () => {
    const bot = classicBot();
    const levels = [lvl(0, 90, { lotQty: 1, lotPrice: 90 }), lvl(1, 100, { lotQty: 1, lotPrice: 100 }), lvl(2, 110)];
    const fake = installFakes({ bot, levels });
    // Venue executes only 1.5 of 2.0 at 110. Hand PnL: 1*(110-90)+0.5*(110-100)=25.
    const b = broker({ async placeMarket(p) { return { orderId: 'M', executedQty: 1.5, avgPrice: 110, commission: 0 }; } });
    try {
        const res = await gridBot.__test.closeAllLots(bot, levels, b, FILTERS, 110, { reason: 'test' });
        assert.equal(res.closedQty, 1.5); assert.equal(res.residualQty, 0.5); assert.equal(res.pnl, 25);
        assert.equal(levels[0].lotQty, 0); assert.equal(levels[1].lotQty, 0.5);
        assert.equal(levels[1].pendingExit, true);
    } finally { fake.restore(); }
});

test('GRID-06/07: classic occupied exit target → pendingExit, healing places it; partial exit → replacement exit', async () => {
    const bot = classicBot();
    const levels = [
        lvl(0, 90, { side: 'buy', orderId: 'B0', qty: 1, status: 'pending' }),
        lvl(1, 100, { side: 'buy', orderId: 'B1', qty: 1, status: 'pending' }),
        lvl(2, 110),
    ];
    const fake = installFakes({ bot, levels });
    const b = broker();
    try {
        await gridBot.__test.handleLevelFill(bot, 0, { orderId: 'B0', origQty: 1, avgPrice: 90, commission: 0 }, levels, b, FILTERS, Date.now(), 1);
        assert.equal(levels[0].lotQty, 1);
        assert.equal(levels[0].pendingExit, true, 'occupied target must record pending exit');
        assert.ok(!fake.state.logs.some((l) => /SELL placed/.test(l.message)), 'must not log a sell that was not placed');
        // Healing cancels the occupying entry and places the exit.
        const holes = await gridBot.__test.healLadder(bot, b, FILTERS, levels, 95, Date.now());
        assert.equal(levels[1].side, 'sell'); assert.ok(levels[1].orderId);
        assert.equal(levels[0].pendingExit, false);
        assert.equal(holes, 0);
        // Partial exit: sell 0.4 of lot 1 → residual 0.6 gets replacement sell.
        levels[1].qty = 1;
        await gridBot.__test.handleLevelFill(bot, 1, { orderId: levels[1].orderId, origQty: 1, avgPrice: 100, commission: 0 }, levels, b, FILTERS, Date.now(), 0.4);
        assert.equal(levels[0].lotQty, 0.6);
        assert.equal(levels[1].side, 'sell', 'replacement exit rests for residual');
        assert.equal(levels[1].qty, 0.6);
        assert.equal(fake.state.fills.length, 1);
        // Reprocessing the same fill order id does not double-count aggregates.
        const profitBefore = bot.realizedProfit;
        levels[1].sourceLevel = 0;
        await gridBot.__test.handleLevelFill(bot, 1, { orderId: fake.state.fills[0].orderId, origQty: 1, avgPrice: 100, commission: 0 }, levels, b, FILTERS, Date.now(), 0.4);
        assert.equal(bot.realizedProfit, profitBefore);
    } finally { fake.restore(); }
});

test('GRID-30: running bot with missing levels errors, never re-inits from poll (classic + spot)', async () => {
    const cbot = classicBot();
    let fake = installFakes({ bot: cbot, levels: [] });
    const b = broker();
    gridBot.setBrokerFactory(() => b);
    try {
        const res = await gridBot.__test.pollBotUnlocked(cbot, Date.now());
        assert.equal(res.ok, false); assert.equal(res.missingLevels, true);
        assert.deepEqual(res.liveOrderIds, ['live-1']);
        assert.equal(b.calls.some(([m]) => m === 'placeMarket' || m === 'placeLimit'), false);
    } finally { fake.restore(); gridBot.setBrokerFactory(null); }

    const sbot = spotBot();
    fake = installFakes({ bot: sbot, levels: [] });
    spotGrid.setBrokerFactory(() => b);
    try {
        const res = await spotGrid.pollBot(sbot, Date.now());
        assert.equal(res.ok, false); assert.equal(res.missingLevels, true);
        assert.equal(b.calls.some(([m]) => m === 'placeMarket'), false);
    } finally { fake.restore(); spotGrid.setBrokerFactory(null); }
});

test('GRID-05: spot poll settles a just-filled buy before take-profit liquidation', async () => {
    const bot = spotBot({ takeProfitEnabled: true, takeProfitPrice: 105, reservedBaseQty: 1 });
    const levels = [
        lvl(0, 90),
        lvl(1, 100, { side: 'buy', orderId: 'B1', qty: 1, status: 'pending' }),
        lvl(2, 110, { side: 'sell', orderId: 'S2', qty: 1, status: 'pending', lotQty: 1, lotPrice: 95 }),
    ];
    const fake = installFakes({ bot, levels });
    const sold = [];
    const b = broker({
        async getPrice() { return 106; },
        async getOrder(_s, id) {
            if (String(id) === 'B1') return { orderId: 'B1', status: 'FILLED', executedQty: 1, origQty: 1, avgPrice: 100 };
            return { orderId: String(id), status: 'NEW', executedQty: 0, origQty: 1 };
        },
        async placeMarket(p) { sold.push(p.quantity); return { orderId: 'M', executedQty: p.quantity, avgPrice: 106 }; },
    });
    spotGrid.setBrokerFactory(() => b);
    try {
        const res = await spotGrid.pollBot(bot, Date.now());
        assert.equal(res.triggered, 'take_profit', JSON.stringify({res, logs: fake.state.logs.map(l=>l.message)}));
        // Just-filled lot included: inventory 2, capped to owned base 1.999
        // (buy fee), not just the stale pre-fill 1. Fee dust stays recorded.
        assert.deepEqual(sold, [1.999]);
    } finally { fake.restore(); spotGrid.setBrokerFactory(null); }
});

test('GRID-32/33/34: spot edge lots preserved, merge preserves lot, partial sell replacement', async () => {
    const bot = spotBot({ quoteBudget: 1000 });
    const levels = [lvl(0, 90), lvl(1, 100), lvl(2, 110, { side: 'buy', orderId: 'BT', qty: 2, status: 'pending', lotQty: 1, lotPrice: 80 })];
    const fake = installFakes({ bot, levels });
    const b = broker({ async getBaseBalance() { return 100; } });
    try {
        // Top-level buy fill merges with parked lot: 1@80 + 2@110(+fee .22) → qty 3.
        await spotGrid.__test.handleBuyFill(bot, levels[2], levels, { orderId: 'BT', executedQty: 2, origQty: 2, avgPrice: 110 }, b, FILTERS, Date.now());
        assert.equal(levels[2].lotQty, 3);
        assert.equal(levels[2].pendingExit, true);
        // placeOrMergeBuy on a lot level preserves the lot.
        await spotGrid.__test.placeOrMergeBuy(bot, levels[2], 1, b, FILTERS);
        assert.equal(levels[2].lotQty, 3, 'merge buy must not erase lot');
        // Bottom-level sell fill → pending buy-back recorded.
        levels[0].side = 'sell'; levels[0].orderId = 'SB'; levels[0].qty = 1; levels[0].status = 'pending';
        levels[0].lotQty = 1; levels[0].lotPrice = 85;
        await spotGrid.__test.handleSellFill(bot, levels[0], levels, { orderId: 'SB', executedQty: 1, origQty: 1, avgPrice: 90 }, b, FILTERS, Date.now());
        assert.equal(levels[0].pendingBuybackQty, 1);
        // Partial sell: lot 2, executed 0.5 → leftover 1.5 replacement sell.
        bot.reservedBaseQty = 10;
        levels[1].side = 'sell'; levels[1].orderId = 'SP'; levels[1].qty = 2; levels[1].status = 'pending';
        levels[1].lotQty = 2; levels[1].lotPrice = 95;
        await spotGrid.__test.handleSellFill(bot, levels[1], levels, { orderId: 'SP', executedQty: 0.5, origQty: 2, avgPrice: 100 }, b, FILTERS, Date.now());
        assert.equal(levels[1].lotQty, 1.5);
        assert.equal(levels[1].side, 'sell'); assert.equal(levels[1].qty, 1.5);
    } finally { fake.restore(); }
});

test('GRID-35: auto top-up maths hand-calculated (principal is not a fee)', async () => {
    // Lot 1.0 @ 100. Wallet holds 0.9, need 1.0, shortfall 0.1.
    // Top-up buys gross so net covers shortfall; broker executes exactly 0.1 @110 in this fake
    // by returning executedQty 0.1 regardless of requested gross (feeRate 0.001 → fee 0.011).
    const bot = spotBot({ autoTopUpFees: true, quoteBudget: 1000, totalFees: 0, reservedBaseQty: 0.9 });
    const target = lvl(1, 100, { lotQty: 1, lotPrice: 100 });
    const levels = [lvl(0, 90), target, lvl(2, 110)];
    const fake = installFakes({ bot, levels });
    const b = broker({
        async getBaseBalance() { return 0.9; },
        async placeMarket() { return { orderId: 'T', executedQty: 0.1, avgPrice: 110 }; },
    });
    try {
        await spotGrid.__test.ensureBaseForSell(bot, b, levels, target, 1, 110, FILTERS, Date.now());
        const fee = 0.1 * 110 * 0.001; // 0.011
        const netExtra = 0.1 * (1 - 0.001); // 0.0999
        assert.ok(Math.abs(bot.totalFees - fee) < 1e-9, `totalFees ${bot.totalFees} != fee only ${fee}`);
        assert.ok(Math.abs(target.lotQty - (1 + netExtra)) < 1e-9);
        const expectedAvg = (100 + 11 + fee) / (1 + netExtra);
        assert.ok(Math.abs(target.lotPrice - expectedAvg) < 1e-9, `${target.lotPrice} != ${expectedAvg}`);
        assert.ok(Math.abs(bot.quoteBudget - (1000 - 11 - fee)) < 1e-9);
    } finally { fake.restore(); }
});

test('GRID-31/39: liquidation capped to reserved base, partial execution leaves residual', async () => {
    const bot = spotBot({ reservedBaseQty: 1, quoteBudget: 0 });
    const levels = [lvl(0, 90, { lotQty: 1, lotPrice: 90 }), lvl(1, 100, { lotQty: 1, lotPrice: 100 }), lvl(2, 110)];
    const fake = installFakes({ bot, levels });
    const seen = [];
    const b = broker({ async placeMarket(p) { seen.push(p.quantity); return { orderId: 'M', executedQty: 0.6, avgPrice: 110 }; } });
    try {
        const res = await spotGrid.__test.liquidateInventory(bot, b, levels, 110, FILTERS, 'test');
        assert.deepEqual(seen, [1], 'sell capped to reserved 1, not recorded 2');
        assert.equal(res.soldQty, 0.6); assert.equal(res.residualQty, 1.4);
        assert.equal(levels[0].lotQty, 0.4); assert.equal(levels[1].lotQty, 1);
    } finally { fake.restore(); }
});

test('GRID-31: both-funding start refuses when held base is insufficient', async () => {
    const bot = spotBot({ fundingMode: 'both', investmentAmount: 300 });
    const fake = installFakes({ bot, levels: [] });
    const b = broker({ async getBaseBalance() { return 0.001; } });
    try {
        await assert.rejects(() => spotGrid.__test.initSpotGrid(bot, b, FILTERS, 100, Date.now()), /already in your wallet/);
        assert.equal(b.calls.some(([m]) => m === 'placeLimit'), false);
    } finally { fake.restore(); }
});

test('GRID-37: rebuild preserves total qty incl. dust and parks explicitly above range', async () => {
    const bot = spotBot({ quoteBudget: 0 });
    // Inventory 1.0005 across lots; sell levels at 100/110 with step 0.001.
    const levels = [lvl(0, 90, { lotQty: 0.5005, lotPrice: 90 }), lvl(1, 100, { lotQty: 0.5, lotPrice: 100 }), lvl(2, 110)];
    const fake = installFakes({ bot, levels });
    const b = broker({ async getBaseBalance() { return 10; } });
    try {
        await spotGrid.__test.rebuildSpotLadder(bot, b, FILTERS, 95, levels, Date.now());
        const total = levels.reduce((s, l) => s + (l.lotQty || 0), 0);
        assert.ok(Math.abs(total - 1.0005) < 1e-9, `total ${total} != 1.0005 (dust preserved)`);
        // Price above range → parked pending on top.
        const levels2 = [lvl(0, 90, { lotQty: 1, lotPrice: 90 }), lvl(1, 100), lvl(2, 110)];
        fake.state.levels = levels2;
        await spotGrid.__test.rebuildSpotLadder(bot, b, FILTERS, 120, levels2, Date.now());
        assert.equal(levels2[2].lotQty, 1); assert.equal(levels2[2].pendingExit, true);
    } finally { fake.restore(); }
});

test('GRID-19: OANDA reduce-only capped to position, refused flat/wrong-side', async () => {
    const origPos = oanda.getPositions; const origPlace = oanda.placeOrder; const origRaw = oanda.getRawInstruments;
    oanda.getRawInstruments = async () => [{ name: 'EUR_USD', displayPrecision: 5, minimumTradeSize: '1', tradeUnitsPrecision: 0 }];
    let position = [{ symbol: 'EUR_USD', side: 'Buy', size: 500, entryPrice: 1.08 }];
    const placed = [];
    oanda.getPositions = async () => position;
    oanda.placeOrder = async (store, p) => { placed.push(p); return { orderId: '1', units: p.units, price: 1.09, status: 'FILLED' }; };
    try {
        const b = brokerLib.__test.makeOandaBroker({ practice: false });
        await b.placeMarket({ symbol: 'EUR_USD', side: 'sell', quantity: 1000, reduceOnly: true });
        assert.equal(placed[0].units, 500, 'capped to long position');
        assert.equal(placed[0].reduceOnly, true);
        await assert.rejects(() => b.placeMarket({ symbol: 'EUR_USD', side: 'buy', quantity: 100, reduceOnly: true }), /refused: no short position/);
        position = [];
        await assert.rejects(() => b.placeLimit({ symbol: 'EUR_USD', side: 'sell', price: 1.1, quantity: 100, reduceOnly: true }), /refused/);
        assert.equal(placed.length, 1, 'refused exits never reach OANDA');
    } finally { oanda.getPositions = origPos; oanda.placeOrder = origPlace; oanda.getRawInstruments = origRaw; }
});

test('GRID-24: demo leverage wallet truncation never drops resting orders', async () => {
    const origFind = DemoAccount.findOne; const origCreate = DemoAccount.create; const origUpdate = DemoAccount.updateOne;
    const orders = [{ orderId: 'resting-old', status: 'NEW', symbol: 'BTCUSDT', side: 'buy', qty: 0.01, price: 90 }];
    for (let i = 0; i < 2100; i += 1) orders.push({ orderId: `t${i}`, status: 'FILLED', symbol: 'BTCUSDT' });
    const acc = { userId: 'u-demo', dcaWallet: { quote: 10000, positions: {}, orders, seq: 3000, leverage: 1 } };
    DemoAccount.findOne = async () => JSON.parse(JSON.stringify(acc));
    DemoAccount.create = async (doc) => doc;
    let saved = null;
    DemoAccount.updateOne = async (q, u) => { saved = u.$set.dcaWallet; acc.dcaWallet = saved; return { modifiedCount: 1 }; };
    try {
        const b = brokerLib.__test.makeDemoLeverageBroker('u-demo', 'crypto');
        // setLeverage triggers a wallet save without needing a live price.
        await b.setLeverage('BTCUSDT', 1);
        assert.ok(saved, 'wallet was saved');
        assert.ok(saved.orders.some((o) => o.orderId === 'resting-old' && o.status === 'NEW'), 'resting order survives truncation');
        assert.ok(saved.orders.length <= 1501);
    } finally { DemoAccount.findOne = origFind; DemoAccount.create = origCreate; DemoAccount.updateOne = origUpdate; }
});

test('GRID-45: empty/unknown stored account never defaults to live', async () => {
    await assert.rejects(() => brokerLib.getBroker('u1', 'binance', ''), /Refusing to guess a live account/);
    await assert.rejects(() => brokerLib.getBroker('u1', 'oanda', 'binance:mainnet'), /Refusing to guess/);
    await assert.rejects(() => brokerLib.getSpotBroker('u1', ''), /Refusing to guess/);
    const demo = await brokerLib.getBroker('u1', 'binance', 'demo:paper');
    assert.ok(demo && typeof demo.placeMarket === 'function');
});
