'use strict';

// Regression tests for the post-Tier-1 bot verification criticals
// (scanr-tier1/verify/bots.md C1–C6 + trivial non-criticals), adapted from
// the fresh scenario scripts that found them. Fake DB clones on read/write
// so persistence bugs are not masked by aliasing; fake venue tracks
// position/wallet, partial fills, cancel failures and client-ID dedupe.
// Mocks only — no live trades, keys or prod DB.

const test = require('node:test');
const assert = require('node:assert/strict');
const models = require('../models');
const gridBot = require('../gridBot');
const spotGrid = require('../spotGrid');
const dcaBot = require('../dcaBot');
const { gridClientId, dcaClientId } = require('../utils/clientOrderId');

const FILTERS = { tickSize: 0.01, stepSize: 0.001, minQty: 0.001, minNotional: 5 };
const BID = 'aaaaaaaaaaaaaaaaaaaaaaaa'; // realistic 24-char ObjectId
const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));
const approx = (actual, expected, tol = 1e-6) => assert.ok(Math.abs(Number(actual) - expected) <= tol, `actual=${actual} expected=${expected}`);

// ---------- fake DB ----------
function matchVal(actual, cond) {
    if (cond && typeof cond === 'object' && !(cond instanceof Date) && !Array.isArray(cond)) {
        if ('$in' in cond) return cond.$in.some((v) => String(actual) === String(v));
        if ('$ne' in cond) return String(actual) !== String(cond.$ne);
        if ('$exists' in cond) return cond.$exists ? actual !== undefined : actual === undefined;
        if ('$lt' in cond) return new Date(actual) < new Date(cond.$lt);
        if ('$gt' in cond) return new Date(actual) > new Date(cond.$gt);
        return false;
    }
    if (actual == null || cond == null) return actual == cond;
    return String(actual) === String(cond);
}
function matches(doc, filter) {
    return Object.entries(filter || {}).every(([k, v]) => {
        if (k === '$or') return v.some((f) => matches(doc, f));
        if (k === '$and') return v.every((f) => matches(doc, f));
        return matchVal(doc[k], v);
    });
}
function chain(getValue) {
    let sortSpec = null;
    const compute = () => {
        let v = getValue();
        if (Array.isArray(v) && sortSpec) {
            const [field, dir] = Object.entries(sortSpec)[0];
            v = [...v].sort((a, b) => (a[field] < b[field] ? -1 : a[field] > b[field] ? 1 : 0) * (dir < 0 ? -1 : 1));
        }
        return clone(v);
    };
    const q = {
        sort(s) { sortSpec = s; return q; },
        select() { return q; }, limit() { return q; },
        lean: async () => compute(),
        then(res, rej) { return Promise.resolve().then(compute).then(res, rej); },
        catch(rej) { return Promise.resolve().then(compute).catch(rej); },
    };
    return q;
}
function makeCollection(store, name) {
    let seq = 0;
    return {
        find: (f = {}) => chain(() => store[name].filter((d) => matches(d, f))),
        findOne: (f = {}) => chain(() => store[name].find((d) => matches(d, f)) || null),
        findById: (id) => chain(() => store[name].find((d) => String(d._id) === String(id)) || null),
        create: async (doc) => { const d = clone(doc); if (!d._id) d._id = `${name}-${++seq}`; store[name].push(d); return clone(d); },
        insertMany: async (docs) => docs.map((doc) => { const d = clone(doc); if (!d._id) d._id = `${name}-${++seq}`; store[name].push(d); return clone(d); }),
        updateOne: async (f, u) => {
            const d = store[name].find((x) => matches(x, f));
            if (!d) return { modifiedCount: 0, matchedCount: 0 };
            if (u.$set) Object.assign(d, clone(u.$set));
            if (u.$inc) for (const [k, v] of Object.entries(u.$inc)) d[k] = (Number(d[k]) || 0) + v;
            if (!u.$set && !u.$inc) Object.assign(d, clone(u));
            return { modifiedCount: 1, matchedCount: 1 };
        },
        findOneAndUpdate: (f, u) => chain(() => {
            const d = store[name].find((x) => matches(x, f));
            if (!d) return null;
            if (u.$set) Object.assign(d, clone(u.$set));
            if (u.$inc) for (const [k, v] of Object.entries(u.$inc)) d[k] = (Number(d[k]) || 0) + v;
            return d;
        }),
        deleteOne: async (f) => { const i = store[name].findIndex((d) => matches(d, f)); if (i >= 0) store[name].splice(i, 1); return { deletedCount: i >= 0 ? 1 : 0 }; },
        deleteMany: async (f) => { const before = store[name].length; store[name] = store[name].filter((d) => !matches(d, f)); return { deletedCount: before - store[name].length }; },
        exists: async (f) => { const d = store[name].find((x) => matches(x, f)); return d ? { _id: d._id } : null; },
        distinct: async (field, f = {}) => [...new Set(store[name].filter((d) => matches(d, f)).map((d) => d[field]))],
    };
}
const MODEL_MAP = {
    DcaBot: 'dcaBots', DcaDeal: 'dcaDeals', GridBot: 'gridBots', GridLevel: 'gridLevels',
    GridFill: 'gridFills', BotLog: 'logs', DemoAccount: 'demoAccounts', DemoOrder: 'demoOrders',
    CustomIndicator: 'customIndicators', EngineLock: 'engineLocks', User: 'users',
};
function installDb(seed = {}) {
    const store = {};
    for (const name of Object.values(MODEL_MAP)) store[name] = clone(seed[name] || []);
    const orig = {};
    for (const [modelName, collName] of Object.entries(MODEL_MAP)) {
        const M = models[modelName];
        if (!M) continue;
        const coll = makeCollection(store, collName);
        orig[modelName] = {};
        for (const k of Object.keys(coll)) { orig[modelName][k] = M[k]; M[k] = coll[k]; }
    }
    return { store, restore() { for (const [m, fns] of Object.entries(orig)) Object.assign(models[m], fns); } };
}

// ---------- fake venue ----------
class Venue {
    constructor(opts = {}) {
        this.price = opts.price ?? 100;
        this.filters = opts.filters || FILTERS;
        this.feeRate = opts.feeRate ?? 0.001;
        this.balance = opts.balance ?? 100000;
        this.orders = new Map(); this.seq = 0; this.calls = [];
        this.netQty = opts.netQty ?? 0;
        this.spot = !!opts.spot;
        this.wallet = { quote: opts.quote ?? 100000, base: opts.base ?? 0, lockedQuote: 0, lockedBase: 0 };
        this.spotFeeRate = opts.spotFeeRate ?? 0.001;
        this.cancelThrows = new Set();
        this.marketPartialQty = null;
        this.dedupeClientId = !!opts.dedupeClientId;
        this.now = opts.now ?? Date.now();
        this.venue = 'binance';
    }
    async getPrice() { return this.price; }
    async getBidAsk() { return { bid: this.price, ask: this.price, mid: this.price }; }
    async getFilters() { return { ...this.filters }; }
    async getBalance() { return this.spot ? this.wallet.quote : this.balance; }
    async getAvailableBalance() { return this.spot ? this.wallet.quote : this.balance; }
    async getQuoteBalance() { return this.wallet.quote; }
    async getBaseBalance() { return this.wallet.base; }
    async setLeverage() { return { ok: true }; }
    async getFunding() { return null; }
    async getPosition() {
        return { size: this.netQty, legs: this.netQty ? [{ positionSide: this.netQty > 0 ? 'LONG' : 'SHORT', size: this.netQty, qty: Math.abs(this.netQty) }] : [] };
    }
    _newOrder(p, type) {
        const id = `O${++this.seq}`;
        const o = {
            orderId: id, clientOrderId: p.clientOrderId || '', symbol: p.symbol, side: p.side, type,
            price: p.price || 0, stopPrice: p.stopPrice || 0, origQty: p.quantity, executedQty: 0,
            avgPrice: 0, commission: 0, status: 'NEW', reduceOnly: !!p.reduceOnly,
            positionSide: p.positionSide || '', ownerId: p.ownerId || '', updateTime: this.now,
        };
        this.orders.set(id, o);
        return o;
    }
    _dedupe(p) {
        if (!this.dedupeClientId || !p.clientOrderId) return null;
        const prior = [...this.orders.values()].find((o) => o.clientOrderId === p.clientOrderId);
        return prior ? clone(prior) : null;
    }
    async placeMarket(p) {
        this.calls.push({ m: 'placeMarket', ...p });
        const prior = this._dedupe(p);
        if (prior) return prior;
        let qty = p.quantity;
        if (!this.spot && p.reduceOnly) {
            const closable = p.side === 'sell' ? Math.max(0, this.netQty) : Math.max(0, -this.netQty);
            if (!(closable > 0)) { const e = new Error('Reduce-only refused: no position'); e.code = 'REDUCE_ONLY_NO_POSITION'; throw e; }
            qty = Math.min(qty, closable);
        }
        if (this.marketPartialQty != null) { qty = Math.min(qty, this.marketPartialQty); this.marketPartialQty = null; }
        const o = this._newOrder(p, 'MARKET');
        o.status = 'FILLED'; o.executedQty = qty; o.avgPrice = this.price; o.price = this.price;
        if (this.spot) {
            if (p.side === 'buy') {
                const cost = qty * this.price;
                if (this.wallet.quote + 1e-9 < cost) throw new Error('Insufficient quote balance');
                this.wallet.quote -= cost; this.wallet.base += qty * (1 - this.spotFeeRate);
                o.commissionByAsset = { BTC: qty * this.spotFeeRate };
            } else {
                if (this.wallet.base + 1e-9 < qty) throw new Error('Insufficient base balance');
                this.wallet.base -= qty; this.wallet.quote += qty * this.price * (1 - this.spotFeeRate);
                o.commission = qty * this.price * this.spotFeeRate;
                o.commissionByAsset = { USDT: o.commission };
            }
        } else {
            o.commission = qty * this.price * this.feeRate;
            this.netQty = Number((this.netQty + (p.side === 'buy' ? qty : -qty)).toFixed(10));
        }
        return clone(o);
    }
    async placeLimit(p) {
        this.calls.push({ m: 'placeLimit', ...p });
        const prior = this._dedupe(p);
        if (prior) return prior;
        if (this.spot) {
            if (p.side === 'buy') {
                const cost = p.price * p.quantity;
                if (this.wallet.quote + 1e-9 < cost) throw new Error('Insufficient quote balance');
                this.wallet.quote -= cost; this.wallet.lockedQuote += cost;
            } else {
                if (this.wallet.base + 1e-9 < p.quantity) throw new Error('Insufficient base balance');
                this.wallet.base -= p.quantity; this.wallet.lockedBase += p.quantity;
            }
        }
        return clone(this._newOrder(p, 'LIMIT'));
    }
    async placeStopMarket(p) { this.calls.push({ m: 'placeStopMarket', ...p }); return clone(this._newOrder(p, 'STOP_MARKET')); }
    async getOrder(_s, id) {
        const o = this.orders.get(String(id));
        if (!o) throw new Error(`Order not found ${id}`);
        return clone(o);
    }
    async getOrderByClientId(_s, cid) {
        const o = [...this.orders.values()].find((x) => x.clientOrderId === cid);
        return o ? clone(o) : null;
    }
    async cancelOrder(_s, id) {
        this.calls.push({ m: 'cancel', id: String(id) });
        if (this.cancelThrows.has(String(id))) throw new Error('network timeout on cancel');
        const o = this.orders.get(String(id));
        if (!o) return { ok: false, gone: true, orderId: String(id) };
        if (o.status === 'FILLED' || o.status === 'CANCELED') return { ok: false, gone: true, alreadyTerminal: true, orderId: String(id) };
        if (this.spot) {
            const rem = o.origQty - o.executedQty;
            if (o.side === 'buy') { this.wallet.lockedQuote -= o.price * rem; this.wallet.quote += o.price * rem; }
            else { this.wallet.lockedBase -= rem; this.wallet.base += rem; }
        }
        o.status = 'CANCELED'; o.updateTime = this.now;
        return { ok: true, orderId: String(id) };
    }
    async getOpenOrders() { return [...this.orders.values()].filter((o) => o.status === 'NEW' || o.status === 'PARTIALLY_FILLED').map(clone); }
    fill(id, qty, price, opts = {}) {
        const o = this.orders.get(String(id));
        if (!o) throw new Error('fill: unknown order ' + id);
        const inc = Math.min(qty, o.origQty - o.executedQty);
        const prevExec = o.executedQty;
        o.executedQty = Number((o.executedQty + inc).toFixed(10));
        o.avgPrice = o.executedQty > 0 ? ((o.avgPrice * prevExec) + price * inc) / o.executedQty : price;
        o.commission += opts.commission ?? (this.spot ? 0 : inc * price * this.feeRate);
        o.status = opts.terminal === false && o.executedQty < o.origQty ? 'PARTIALLY_FILLED'
            : (o.executedQty >= o.origQty - 1e-12 ? 'FILLED' : (opts.status || 'CANCELED'));
        o.updateTime = opts.ts ?? this.now;
        if (this.spot) {
            if (o.side === 'buy') {
                this.wallet.lockedQuote -= o.price * inc;
                this.wallet.quote += (o.price - price) * inc;
                this.wallet.base += inc * (1 - this.spotFeeRate);
            } else {
                this.wallet.lockedBase -= inc;
                this.wallet.quote += inc * price * (1 - this.spotFeeRate);
            }
        } else {
            this.netQty = Number((this.netQty + (o.side === 'buy' ? inc : -inc)).toFixed(10));
        }
        return clone(o);
    }
    resting() { return [...this.orders.values()].filter((o) => o.status === 'NEW' || o.status === 'PARTIALLY_FILLED'); }
}

// ---------- seeds / setup ----------
const classicSeed = (over = {}) => ({
    _id: BID, userId: 'u1', name: 'Verify Grid', symbol: 'BTCUSDT', venue: 'binance', exchangeAccount: 'binance:mainnet',
    direction: 'long', status: 'stopped', gridCount: 5, lowerPrice: 90, upperPrice: 110, gridMode: 'arithmetic',
    investmentAmount: 500, leverage: 1, trailingUp: false, trailingDown: false,
    takeProfitEnabled: false, stopLossEnabled: false, autoCloseEnabled: false,
    realizedProfit: 0, totalFees: 0, completedCycles: 0, inventoryQty: 0, ...over,
});
const spotSeed = (over = {}) => ({
    _id: BID, userId: 'u1', name: 'Verify Spot', symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT',
    venue: 'binance', exchangeAccount: 'binance:mainnet', spotGrid: true, direction: 'long', status: 'stopped',
    gridCount: 4, lowerPrice: 90, upperPrice: 110, gridMode: 'arithmetic', investmentAmount: 1000,
    leverage: 1, trailingUp: false, trailingDown: false, takeProfitEnabled: false, stopLossEnabled: false,
    autoCloseEnabled: false, autoTopUpFees: false, feeRate: 0.001, fundingMode: 'quote',
    realizedProfit: 0, totalFees: 0, completedCycles: 0, inventoryQty: 0, quoteBudget: 0, pnlHistory: [], entryFills: [], ...over,
});
const dcaSeed = (over = {}) => ({
    _id: 'b1', userId: 'u1', name: 'Verify DCA', symbol: 'BTCUSDT', venue: 'binance', exchangeAccount: 'binance:mainnet',
    direction: 'long', status: 'running', baseOrderSize: 1000, safetyOrderSize: 1000, safetyOrderSizeScale: 1,
    maxSafetyOrders: 3, priceDeviationPct: 10, priceDeviationScale: 1, takeProfitPct: 2, stopLossPct: 5,
    cooldownAfterCloseMinutes: 15, leverage: 1, entryTrigger: 'immediate', netTakeProfit: true, feeRatePct: 0.1,
    closedDeals: 0, realizedPnl: 0, feesPaid: 0, nextDealAt: null, pendingSignal: null, ...over,
});
const lvl = (i, price, over = {}) => ({
    _id: `lv${i}`, gridBotId: BID, userId: 'u1', levelIndex: i, price, side: '', orderId: null, clientId: '',
    status: 'empty', qty: 0, sourceLevel: null, lotQty: 0, lotPrice: 0, lotAt: null,
    pendingExit: false, pendingExitPolls: 0, pendingBuybackQty: 0, orderSeq: 0, recordedExecQty: 0, recordedExecCommission: 0, ...over,
});
function setupClassic(over = {}, venueOpts = {}, seedLevels = null) {
    const db = installDb({ gridBots: [classicSeed(over)], gridLevels: seedLevels || [] });
    const venue = new Venue({ price: 102, ...venueOpts });
    gridBot.setBrokerFactory(() => venue);
    return { db, venue, bot: () => clone(db.store.gridBots[0]), levels: () => clone(db.store.gridLevels).sort((a, b) => a.levelIndex - b.levelIndex) };
}
function setupSpot(over = {}, venueOpts = {}, seedLevels = null) {
    const db = installDb({ gridBots: [spotSeed(over)], gridLevels: seedLevels || [] });
    const venue = new Venue({ price: 100, spot: true, quote: 100000, base: 0, ...venueOpts });
    spotGrid.setBrokerFactory(() => venue);
    gridBot.setBrokerFactory(() => venue);
    return { db, venue, bot: () => clone(db.store.gridBots[0]), levels: () => clone(db.store.gridLevels).sort((a, b) => a.levelIndex - b.levelIndex) };
}
function setupDca(over = {}, venueOpts = {}) {
    const db = installDb({ dcaBots: [dcaSeed(over)] });
    const venue = new Venue({ price: 100, ...venueOpts });
    dcaBot.setBrokerFactory(() => venue);
    dcaBot.setNotifier(async () => {});
    return { db, venue, bot: () => clone(db.store.dcaBots[0]), deal: () => clone(db.store.dcaDeals[db.store.dcaDeals.length - 1]) };
}
function teardown(db) {
    gridBot.setBrokerFactory(null); spotGrid.setBrokerFactory(null); dcaBot.setBrokerFactory(null);
    db.restore();
}

// ---------- C1: client-ID truncation collisions ----------
test('C1: grid/spot/DCA client IDs fit 36 chars and stay unique per generation', () => {
    for (const prefix of ['grid', 'sgrid']) {
        const ids = new Set();
        for (let seq = 1; seq <= 1000; seq += 1) {
            const id = gridClientId(prefix, BID, 200, 'sell', seq);
            assert.ok(id.length <= 36, id);
            ids.add(id);
        }
        assert.equal(ids.size, 1000, `${prefix} ids unique for seq 1..1000 at level 200`);
        assert.notEqual(gridClientId(prefix, BID, 2, 'buy', 1), gridClientId(prefix, BID, 2, 'sell', 1));
        assert.notEqual(gridClientId(prefix, BID, 2, 'buy', 1), gridClientId(prefix, BID, 12, 'buy', 1));
    }
    const manual = [0, 4, 6, 10].map((q) => dcaClientId(BID, 'm', Math.round(q * 1e8)));
    assert.equal(new Set(manual).size, 4, 'manual-close ids unique per closedQty');
    assert.ok(manual.every((id) => id.length <= 36));
    assert.equal(dcaClientId(BID, 'm', 400000000), dcaClientId(BID, 'm', 400000000), 'same intent -> same ID (retry dedupes)');
    assert.notEqual(dcaClientId(BID, 's1', 1), dcaClientId(BID, 's1', 2));
    assert.notEqual(dcaClientId(BID, 'tp', 1), dcaClientId(BID, 'sl', 1));
});

test('C1/C5: spot merged sell rests as a NEW order on a client-ID-dedupe venue (demo semantics)', async () => {
    const s = setupSpot({}, { quote: 1000, dedupeClientId: true });
    try {
        await spotGrid.startBot('u1', BID);
        let levels = s.levels();
        const buy95 = levels.find((l) => l.price === 95);
        const sell105Before = levels.find((l) => l.price === 105);
        s.venue.fill(buy95.orderId, buy95.qty, 95);
        await spotGrid.pollBot(s.bot(), Date.now() + 5000);
        levels = s.levels();
        const sell105 = levels.find((l) => l.price === 105);
        assert.equal(sell105.side, 'sell');
        assert.notEqual(sell105.orderId, sell105Before.orderId, 'merged sell is a new placement, not the cancelled prior');
        const resting = s.venue.orders.get(sell105.orderId);
        assert.ok(resting && (resting.status === 'NEW' || resting.status === 'PARTIALLY_FILLED'), `merged sell resting: ${resting && resting.status}`);
        assert.ok(sell105.qty > sell105Before.qty && sell105.qty <= sell105.lotQty + 1e-9, `merged qty ${sell105.qty} lot ${sell105.lotQty}`);
        const cids = [...s.venue.orders.values()].map((o) => o.clientOrderId).filter(Boolean);
        assert.equal(new Set(cids).size, cids.length, 'every placement intent has a unique client ID');
    } finally { teardown(s.db); }
});

// ---------- C2: DCA pause/stop pendingSafety ----------
test('C2/D6: DCA pause with unproven safety cancel keeps pendingSafety and does not duplicate on resume', async () => {
    const s = setupDca();
    try {
        const T0 = Date.now();
        await dcaBot.__test.pollBotUnlocked(s.bot(), T0);
        const safetyId = s.deal().pendingSafety.orderId;
        s.venue.cancelThrows.add(safetyId);
        await assert.rejects(() => dcaBot.pauseBot('u1', 'b1'), /could not be verified cancelled/);
        assert.equal(s.bot().status, 'running', 'bot stays running when pause cannot prove the cancel');
        assert.equal(s.deal().pendingSafety.orderId, safetyId, 'pendingSafety kept');
        s.venue.cancelThrows.clear();
        await dcaBot.pauseBot('u1', 'b1');
        assert.equal(s.bot().status, 'paused');
        assert.equal(s.deal().pendingSafety, null);
        await dcaBot.resumeBot('u1', 'b1');
        await dcaBot.__test.pollBotUnlocked(s.bot(), T0 + 30000);
        const safetyBuys = s.venue.resting().filter((o) => o.side === 'buy' && o.price === 90);
        assert.equal(safetyBuys.length, 1, 'exactly one resting safety order');
    } finally { teardown(s.db); }
});

test('C2/D7: DCA pause after safety filled (unpolled) settles the fill and TP covers the full position', async () => {
    const s = setupDca();
    try {
        const T0 = Date.now();
        await dcaBot.__test.pollBotUnlocked(s.bot(), T0);
        s.venue.fill(s.deal().pendingSafety.orderId, 11.111, 90);
        await dcaBot.pauseBot('u1', 'b1');
        approx(s.deal().totalQty, 21.111, 1e-9);
        await dcaBot.resumeBot('u1', 'b1');
        await dcaBot.__test.pollBotUnlocked(s.bot(), T0 + 30000);
        const deal = s.deal();
        approx(deal.totalQty, 21.111, 1e-9);
        approx(s.venue.netQty, 21.111, 1e-9);
        const tp = s.venue.orders.get(deal.tpOrderId);
        approx(tp.origQty, 21.111, 1e-9);
    } finally { teardown(s.db); }
});

test('C2: DCA stop after partial safety fill settles the executed slice', async () => {
    const s = setupDca();
    try {
        const T0 = Date.now();
        await dcaBot.__test.pollBotUnlocked(s.bot(), T0);
        s.venue.fill(s.deal().pendingSafety.orderId, 5, 90, { terminal: false });
        await dcaBot.stopBot('u1', 'b1');
        assert.equal(s.bot().status, 'stopped');
        approx(s.deal().totalQty, 15, 1e-9);
        assert.equal(s.deal().pendingSafety, null);
        assert.equal(s.venue.resting().filter((o) => o.side === 'buy').length, 0, 'safety remainder cancelled');
        const tp = s.venue.orders.get(s.deal().tpOrderId);
        approx(tp.origQty, 15, 1e-9);
    } finally { teardown(s.db); }
});

test('C1/D12: repeat DCA manual close sends a new order instead of adopting the first partial close', async () => {
    const s = setupDca({}, { dedupeClientId: true });
    try {
        await dcaBot.__test.pollBotUnlocked(s.bot(), Date.now());
        s.venue.netQty = 6; s.venue.price = 101;
        const r1 = await dcaBot.closeDealNow('u1', 'b1');
        assert.equal(r1.partial, true);
        approx(s.deal().closedQty, 6, 1e-9);
        s.venue.netQty = 4;
        const r2 = await dcaBot.closeDealNow('u1', 'b1');
        assert.equal(r2.ok, true);
        const manualOrders = [...s.venue.orders.values()].filter((o) => o.type === 'MARKET' && o.side === 'sell');
        assert.equal(manualOrders.length, 2, 'second close is a new market order');
        approx(s.venue.netQty, 0, 1e-9);
        assert.equal(s.deal().status, 'completed');
    } finally { teardown(s.db); }
});

// ---------- C2/C5/C6: classic grid ----------
for (const action of ['pause', 'stop-close', 'close-all']) {
    test(`C2/G5: classic ${action} settles a partially-filled entry instead of losing it`, async () => {
        const s = setupClassic();
        try {
            await gridBot.startBot('u1', BID);
            const levels = s.levels();
            s.venue.fill(levels[2].orderId, 0.4, 100, { terminal: false });
            if (action === 'pause') await gridBot.pauseBot('u1', BID);
            else if (action === 'stop-close') await gridBot.stopBot('u1', BID, { closePosition: true });
            else await gridBot.closeAllNow('u1', BID);
            const recorded = s.levels().reduce((a, l) => a + (l.lotQty || 0), 0);
            assert.ok(Math.abs(recorded - 0.4) < 1e-9 || Math.abs(s.venue.netQty) < 1e-9,
                `recordedLot=${recorded} venueNet=${s.venue.netQty} status=${s.bot().status}`);
            if (action === 'pause') {
                approx(recorded, 0.4, 1e-9);
                assert.equal(s.venue.resting().length, 0, 'pause ends with no resting orders');
            }
        } finally { teardown(s.db); }
    });
}

test('C5/X1: classic non-terminal partial entry records lot + paired exit, next slice resizes exit', async () => {
    const s = setupClassic();
    try {
        const T0 = Date.now();
        await gridBot.startBot('u1', BID);
        let levels = s.levels();
        s.venue.fill(levels[2].orderId, 0.4, 100, { terminal: false });
        await gridBot.pollBot(s.bot(), T0 + 5000);
        levels = s.levels();
        approx(levels[2].lotQty, 0.4, 1e-9);
        assert.equal(levels[3].side, 'sell');
        approx(levels[3].qty, 0.4, 1e-9);
        assert.ok(levels[2].orderId, 'entry remainder keeps resting');
        // second slice fills the entry completely
        s.venue.fill(levels[2].orderId, 0.6, 100);
        await gridBot.pollBot(s.bot(), T0 + 10000);
        levels = s.levels();
        approx(levels[2].lotQty, 1, 1e-9);
        assert.equal(levels[2].orderId, null);
        assert.equal(levels[3].side, 'sell');
        approx(levels[3].qty, 1, 1e-9);
        approx(s.bot().totalFees, 0.1, 1e-9);
    } finally { teardown(s.db); }
});

test('C5: classic non-terminal partial exit records cycle slice, residual stays protected, buyback owed', async () => {
    const s = setupClassic();
    try {
        const T0 = Date.now();
        await gridBot.startBot('u1', BID);
        let levels = s.levels();
        s.venue.fill(levels[2].orderId, 1, 100);
        await gridBot.pollBot(s.bot(), T0 + 5000);
        levels = s.levels();
        s.venue.price = 105;
        s.venue.fill(levels[3].orderId, 0.4, 105, { terminal: false });
        await gridBot.pollBot(s.bot(), T0 + 10000);
        levels = s.levels();
        approx(levels[2].lotQty, 0.6, 1e-9);
        approx(levels[2].pendingBuybackQty, 0.4, 1e-9);
        assert.ok(levels[3].orderId, 'exit remainder keeps resting');
        approx(s.bot().realizedProfit, (105 - 100.1) * 0.4 - 0.042, 1e-9);
        assert.equal(s.db.store.gridFills.length, 1);
        // remainder fills: lot closes, buyback restores full 1.0
        s.venue.fill(levels[3].orderId, 0.6, 105);
        await gridBot.pollBot(s.bot(), T0 + 15000);
        levels = s.levels();
        approx(levels[2].lotQty, 0, 1e-9);
        assert.equal(levels[2].side, 'buy');
        approx(levels[2].qty, 1, 1e-9);
        assert.equal(s.db.store.gridFills.length, 2, 'each exit slice recorded once');
        approx(s.bot().realizedProfit, 4.795, 1e-9);
    } finally { teardown(s.db); }
});

test('C6/G3: classic float-dust lot does not block buyback re-arm', async () => {
    const s = setupClassic();
    try {
        const T0 = Date.now();
        await gridBot.startBot('u1', BID);
        let levels = s.levels();
        s.venue.fill(levels[2].orderId, 0.4, 100); // terminal partial entry
        await gridBot.pollBot(s.bot(), T0 + 5000);
        levels = s.levels();
        approx(levels[2].lotQty, 0.4, 1e-9);
        s.venue.fill(levels[3].orderId, 0.1, 105); // terminal partial exit
        await gridBot.pollBot(s.bot(), T0 + 10000);
        levels = s.levels();
        approx(levels[2].lotQty, 0.3, 1e-9);
        assert.equal(levels[3].side, 'sell');
        approx(levels[3].qty, 0.3, 1e-9);
        s.venue.fill(levels[3].orderId, 0.3, 105);
        await gridBot.pollBot(s.bot(), T0 + 15000);
        levels = s.levels();
        approx(levels[2].lotQty, 0, 1e-12);
        assert.equal(levels[2].side, 'buy', 'buyback re-armed');
        approx(levels[2].qty, 0.4, 1e-9);
        assert.equal(levels[2].pendingExit, false);
    } finally { teardown(s.db); }
});

// ---------- C3/C4/C2/C5: spot grid ----------
test('C3/S1: spot reservations persist after buy and sell poll fills', async () => {
    const s = setupSpot({}, { quote: 1000 });
    try {
        const T0 = Date.now();
        await spotGrid.startBot('u1', BID);
        let levels = s.levels(); const bot = s.bot();
        const buy95 = levels.find((l) => l.price === 95);
        s.venue.fill(buy95.orderId, buy95.qty, 95);
        await spotGrid.pollBot(s.bot(), T0 + 5000);
        levels = s.levels(); const bot2 = s.bot();
        approx(bot2.reservedBaseQty, bot.reservedBaseQty + buy95.qty * 0.999, 1e-6);
        approx(bot2.reservedQuoteQty, bot.reservedQuoteQty - buy95.qty * 95, 1e-6);
        const sell105 = levels.find((l) => l.price === 105);
        s.venue.fill(sell105.orderId, sell105.qty, 105);
        await spotGrid.pollBot(s.bot(), T0 + 10000);
        const bot3 = s.bot();
        approx(bot3.reservedBaseQty, bot2.reservedBaseQty - sell105.qty, 1e-6);
        assert.ok(bot3.reservedQuoteQty > bot2.reservedQuoteQty, 'reserved quote grows by sell proceeds');
    } finally { teardown(s.db); }
});

for (const action of ['pause', 'stop-sell']) {
    test(`C2/S4: spot ${action} settles a partially-filled buy (base accounted)`, async () => {
        const s = setupSpot({}, { quote: 1000 });
        try {
            await spotGrid.startBot('u1', BID);
            const buy95 = s.levels().find((l) => l.price === 95);
            s.venue.fill(buy95.orderId, buy95.qty / 2, 95, { terminal: false });
            if (action === 'pause') await spotGrid.pauseBot('u1', BID);
            else await spotGrid.stopBot('u1', BID, { closePosition: true });
            const recorded = s.levels().reduce((a, l) => a + (l.lotQty || 0), 0);
            const walletBase = s.venue.wallet.base + s.venue.wallet.lockedBase;
            assert.ok(Math.abs(recorded - walletBase) < 0.01 || Math.abs(walletBase) < 0.01,
                `recordedLots=${recorded} walletBase=${walletBase} status=${s.bot().status} reserved=${s.bot().reservedBaseQty}`);
            if (action === 'pause') assert.equal(s.venue.resting().length, 0, 'pause ends order-free');
            if (action === 'stop-sell') assert.equal(s.bot().status, 'stopped');
        } finally { teardown(s.db); }
    });
}

test('C5/X2: spot non-terminal partial buy merges into paired sell; partial sell buy-backs the slice', async () => {
    const s = setupSpot({}, { quote: 1000 });
    try {
        const T0 = Date.now();
        await spotGrid.startBot('u1', BID);
        let levels = s.levels();
        const buy95 = levels.find((l) => l.price === 95);
        const sellBefore = levels.find((l) => l.price === 105);
        s.venue.fill(buy95.orderId, buy95.qty / 2, 95, { terminal: false });
        await spotGrid.pollBot(s.bot(), T0 + 5000);
        levels = s.levels();
        const sell105 = levels.find((l) => l.price === 105);
        assert.ok(sell105.lotQty > sellBefore.lotQty + 0.1, `sell lot grew: ${sellBefore.lotQty} -> ${sell105.lotQty}`);
        assert.equal(sell105.side, 'sell');
        assert.ok(s.levels().find((l) => l.price === 95).orderId, 'buy remainder keeps resting');
        // partial sell slice: profit recorded, buy-back merged below, residual sell rests
        const realizedBefore = s.bot().realizedProfit;
        s.venue.fill(sell105.orderId, 1, 105, { terminal: false });
        await spotGrid.pollBot(s.bot(), T0 + 10000);
        levels = s.levels();
        assert.ok(s.bot().realizedProfit !== realizedBefore, 'sell slice profit recorded');
        const sellAfter = levels.find((l) => l.price === 105);
        assert.ok(sellAfter.orderId && sellAfter.side === 'sell', 'residual sell keeps resting');
        approx(sellAfter.lotQty, sell105.lotQty - 1, 1e-6);
    } finally { teardown(s.db); }
});

test('C4/S6b: spot restart after stop-keep is blocked (no double-buy); stop-sell escape then restart works', async () => {
    const s = setupSpot({}, { quote: 100000 });
    try {
        await spotGrid.startBot('u1', BID);
        await spotGrid.stopBot('u1', BID, { closePosition: false });
        const keptBase = s.venue.wallet.base;
        assert.ok(keptBase > 0);
        await assert.rejects(() => spotGrid.startBot('u1', BID), /kept base inventory/);
        const marketBuys = [...s.venue.orders.values()].filter((o) => o.type === 'MARKET' && o.side === 'buy');
        assert.equal(marketBuys.length, 1, 'no second initial market buy');
        approx(s.venue.wallet.base + s.venue.wallet.lockedBase, keptBase, 1e-9);
        // escape hatch: close-all (stop with sell) on the stopped bot sells kept base
        await spotGrid.stopBot('u1', BID, { closePosition: true });
        assert.ok(s.venue.wallet.base < 0.01, `kept base sold, wallet base=${s.venue.wallet.base}`);
        const res = await spotGrid.startBot('u1', BID);
        assert.equal(res.ok, true);
        assert.equal(s.bot().status, 'running');
    } finally { teardown(s.db); }
});

test('non-critical: spot trailing shifts by the true grid step (range/gridCount)', async () => {
    const s = setupSpot({ trailingUp: true }, { quote: 1000 });
    try {
        await spotGrid.startBot('u1', BID);
        const before = s.levels().map((l) => l.price);
        s.venue.price = 112;
        await spotGrid.pollBot(s.bot(), Date.now() + 5000);
        const after = s.levels().map((l) => l.price);
        const bot = s.bot();
        approx(bot.upperPrice - bot.lowerPrice, 20, 1e-9);
        after.forEach((p, i) => approx(p, before[i] + 5, 1e-9));
    } finally { teardown(s.db); }
});

test('non-critical: spot auto top-up sell qty capped at original needed qty, excess stays residual', async () => {
    const levels = [lvl(0, 90), lvl(1, 95), lvl(2, 105, { lotQty: 1, lotPrice: 100 }), lvl(3, 110)];
    const s = setupSpot({ status: 'running', autoTopUpFees: true, reservedBaseQty: 0.999, quoteBudget: 500, totalFees: 0 },
        { quote: 500, base: 0.999, price: 100 }, levels);
    try {
        const bot = s.bot(); const lv = s.levels();
        const placed = await spotGrid.__test.placeOrMergeSell(bot, lv[2], s.venue, FILTERS, lv, 100, Date.now());
        assert.ok(placed && placed.qty <= 1 + 1e-9, `sell qty capped: ${placed && placed.qty}`);
        assert.ok(lv[2].lotQty > 1, 'top-up excess recorded as residual lot');
        assert.equal(lv[2].pendingExit, true, 'residual explicit');
    } finally { teardown(s.db); }
});

test('non-critical: spot start near range bound uses the allocation level set (no unbudgeted bound order)', async () => {
    const s = setupSpot({}, { quote: 1000, price: 91 });
    try {
        const res = await spotGrid.startBot('u1', BID);
        assert.equal(res.ok, true);
        assert.ok(s.levels().every((l) => l.orderId), 'coherent ladder resting');
    } finally { teardown(s.db); }
});

test('C2/X3: spot merge after partial sell settles the slice; new sell = remaining lot only', async () => {
    const levels = [lvl(0, 90), lvl(1, 95), lvl(2, 105, { lotQty: 2, lotPrice: 100 }), lvl(3, 110)];
    const s = setupSpot({ status: 'running', reservedBaseQty: 2, quoteBudget: 500 },
        { quote: 500, base: 2, price: 100 }, levels);
    try {
        const bot = s.bot(); const lv = s.levels();
        await spotGrid.__test.placeOrMergeSell(bot, lv[2], s.venue, FILTERS, lv, 100, Date.now());
        // resting sell 2 partially fills 0.5; a buy fill then merges +0.5 lot
        // (handleBuyFill also raises reservedBaseQty by the net bought base).
        s.venue.fill(lv[2].orderId, 0.5, 105, { terminal: false });
        lv[2].lotQty = 2.5;
        bot.reservedBaseQty = 2 + 0.5 * 0.999;
        s.venue.wallet.base += 0.5 * 0.999;
        const placed = await spotGrid.__test.placeOrMergeSell(bot, lv[2], s.venue, FILTERS, lv, 100, Date.now() + 1000);
        assert.ok(placed, 'merged sell placed');
        approx(lv[2].lotQty, 2, 1e-9);
        approx(placed.qty, 2, 0.002);
        assert.ok(s.bot().realizedProfit !== 0 || bot.realizedProfit !== 0, 'partial sell slice profit recorded');
    } finally { teardown(s.db); }
});
