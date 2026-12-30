'use strict';

// TERM-14: OANDA protection updates across trades/sides are validated per leg,
// report per-trade results, and restore already-changed trades on a failure.
const test = require('node:test');
const assert = require('node:assert/strict');
const oanda = require('../oanda');
const instruments = require('../instruments');

const EUR_USD = {
    symbol: 'EUR_USD', assetClass: 'forex', venue: 'oanda', base: 'EUR', quote: 'USD',
    pipSize: 0.0001, tickSize: 0.00001, lotStep: 1, minSize: 1, marginRate: 0.02, maxLeverage: 50,
    displayPrecision: 5, contractSize: 100000,
};
const STORE = { apiToken: 'tok', accountId: '001-001', practice: false };

function installFetch({ trades, putHandler }) {
    const calls = [];
    global.fetch = async (url, options = {}) => {
        const u = String(url);
        const body = options.body ? JSON.parse(options.body) : null;
        calls.push({ url: u, method: options.method, body });
        let status = 200;
        let payload = {};
        if (u.includes('/openTrades')) payload = { trades };
        else if (u.includes('/pricing')) payload = { prices: [{ instrument: 'EUR_USD', closeoutBid: '1.10000', closeoutAsk: '1.10020', status: 'tradeable' }] };
        else if (options.method === 'PUT' && u.includes('/trades/')) {
            const m = u.match(/\/trades\/([^/]+)\/orders$/);
            const r = putHandler ? putHandler(m ? decodeURIComponent(m[1]) : '', body) : { status: 200, payload: {} };
            status = r.status || 200;
            payload = r.payload || {};
        }
        return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(payload) };
    };
    return calls;
}

const longTrade = (id, over = {}) => ({ id, instrument: 'EUR_USD', currentUnits: '1000', initialUnits: '1000', price: '1.10000', stopLossOrder: { price: '1.09000' }, takeProfitOrder: { price: '1.12000' }, ...over });
const shortTrade = (id, over = {}) => ({ id, instrument: 'EUR_USD', currentUnits: '-1000', initialUnits: '-1000', price: '1.10000', stopLossOrder: { price: '1.11000' }, takeProfitOrder: { price: '1.08000' }, ...over });

test('TERM-14: two trades, second update fails → response lists changed/failed and restores the changed trade to its previous SL/TP', async () => {
    const originalFetch = global.fetch;
    const originalGetInstrument = instruments.getInstrument;
    instruments.getInstrument = async () => ({ ...EUR_USD });
    const puts = [];
    const calls = installFetch({
        trades: [longTrade('T1'), longTrade('T2', { stopLossOrder: {}, takeProfitOrder: {} })],
        putHandler: (tradeId, body) => {
            puts.push({ tradeId, body });
            if (tradeId === 'T2' && puts.filter((p) => p.tradeId === 'T2').length === 1) {
                return { status: 400, payload: { errorMessage: 'PRICE_PRECISION_EXCEEDED' } };
            }
            return { status: 200, payload: { stopLossOrder: { price: body.stopLoss?.price || '' } } };
        },
    });
    try {
        let err = null;
        try { await oanda.setProtection(STORE, 'EUR_USD', { sl: 1.095, tp: 1.11, side: 'Buy' }); } catch (e) { err = e; }
        assert.ok(err, 'partial failure throws');
        assert.match(err.message, /Protection update failed on OANDA trade T2: PRICE_PRECISION_EXCEEDED/);
        assert.match(err.message, /Changed: T1 — restore applied/);
        assert.deepEqual(err.partialResult.updated, ['T1'], 'first trade reported as changed');
        assert.equal(err.partialResult.failed.tradeId, 'T2', 'second trade reported as failed');
        assert.equal(err.partialResult.failed.error, 'PRICE_PRECISION_EXCEEDED');
        assert.equal(err.partialResult.restore.length, 1);
        assert.deepEqual(err.partialResult.restore[0], {
            tradeId: 'T1', restored: true, previousStopLoss: '1.09000', previousTakeProfit: '1.12000',
        });

        // PUT sequence: T1 (new values) → T2 (rejected) → T1 restore (previous values). No further trades updated.
        assert.deepEqual(puts.map((p) => p.tradeId), ['T1', 'T2', 'T1']);
        assert.equal(puts[0].body.stopLoss.price, '1.09500');
        assert.equal(puts[0].body.takeProfit.price, '1.11000');
        assert.equal(puts[2].body.stopLoss.price, '1.09000', 'T1 restored to its previous stop-loss');
        assert.equal(puts[2].body.takeProfit.price, '1.12000', 'T1 restored to its previous take-profit');
    } finally {
        global.fetch = originalFetch;
        instruments.getInstrument = originalGetInstrument;
    }
});

test('TERM-14: when the restore also fails it is reported (not hidden)', async () => {
    const originalFetch = global.fetch;
    const originalGetInstrument = instruments.getInstrument;
    instruments.getInstrument = async () => ({ ...EUR_USD });
    let t1Puts = 0;
    installFetch({
        trades: [longTrade('T1'), longTrade('T2')],
        putHandler: (tradeId, body) => {
            if (tradeId === 'T1') { t1Puts += 1; if (t1Puts === 2) return { status: 400, payload: { errorMessage: 'MARKET_HALTED' } }; return { status: 200, payload: {} }; }
            return { status: 400, payload: { errorMessage: 'STOP_LOSS_ON_FILL_LOSS' } };
        },
    });
    try {
        let err = null;
        try { await oanda.setProtection(STORE, 'EUR_USD', { sl: 1.095, side: 'Buy' }); } catch (e) { err = e; }
        assert.match(err.message, /Changed: T1 — restore attempted \(some restores failed/);
        assert.equal(err.partialResult.restore[0].tradeId, 'T1');
        assert.equal(err.partialResult.restore[0].restored, false);
        assert.match(err.partialResult.restore[0].error, /MARKET_HALTED/);
    } finally {
        global.fetch = originalFetch;
        instruments.getInstrument = originalGetInstrument;
    }
});

test('TERM-14: long + short on the same symbol requires a side; a named side updates only that leg', async () => {
    const originalFetch = global.fetch;
    const originalGetInstrument = instruments.getInstrument;
    instruments.getInstrument = async () => ({ ...EUR_USD });
    const puts = [];
    installFetch({
        trades: [longTrade('T-LONG'), shortTrade('T-SHORT')],
        putHandler: (tradeId, body) => { puts.push({ tradeId, body }); return { status: 200, payload: {} }; },
    });
    try {
        await assert.rejects(() => oanda.setProtection(STORE, 'EUR_USD', { tp: 1.11 }), /Both long and short OANDA trades exist for EUR_USD — specify side/);
        assert.equal(puts.length, 0, 'ambiguous side-less update sends no PUT at all');

        const res = await oanda.setProtection(STORE, 'EUR_USD', { tp: 1.09, side: 'Sell' });
        assert.equal(res.ok, true);
        assert.deepEqual(res.results, [{ tradeId: 'T-SHORT', ok: true }], 'only the short leg was updated');
        assert.equal(puts.length, 1);
        assert.equal(puts[0].tradeId, 'T-SHORT');
        assert.equal(puts[0].body.takeProfit.price, '1.09000');
        assert.equal(puts[0].body.stopLoss, undefined, 'only the requested leg was touched (no SL change)');
    } finally {
        global.fetch = originalFetch;
        instruments.getInstrument = originalGetInstrument;
    }
});
