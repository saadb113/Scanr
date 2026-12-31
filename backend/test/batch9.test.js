'use strict';
// Batch 9 (final Tier 1 code batch): TERM-29/30/31/34/51/52/53/54,
// DASH-25/26, SYS-34/04/06-prep backend behaviour.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const binance = require('../binance');
const orderFilters = require('../utils/orderFilters');
const terminalOps = require('../terminalOps');
const oanda = require('../oanda');
const { isKillSwitchRequest } = require('../utils/killSwitchPaths');

test('TERM-29: rounding exact for scientific and large steps', () => {
    assert.equal(binance.roundDownToStep(0.00000025, 1e-7), '0.0000002');
    assert.equal(binance.roundDownToStep(123.7, 10), '120');
    assert.equal(binance.roundDownToStep(123.7, 1), '123');
    assert.equal(binance.roundDownToStep(1.2345, 0.001), '1.234');
    assert.equal(binance.roundUpToStep(0.0015, 0.001), '0.002');
    // Buy limit never rounds up through the intended level; sell never down.
    assert.equal(orderFilters.roundLimitPrice(100.005, 0.01, 'buy'), '100.00');
    assert.equal(orderFilters.roundLimitPrice(100.005, 0.01, 'sell'), '100.01');
    // Long protection rounds up (toward market), short rounds down.
    assert.equal(orderFilters.roundProtectionPrice(99.991, 0.01, 'Buy'), '100.00');
    assert.equal(orderFilters.roundProtectionPrice(100.009, 0.01, 'Sell'), '100.00');
});

test('TERM-30: validateOrderFilters enforces min/max/notional/percent band', () => {
    const filters = {
        stepSize: 0.001, minQty: 0.001, maxQty: 10, marketMinQty: 0.002, marketMaxQty: 5,
        tickSize: 0.01, minPrice: 1, maxPrice: 1000, minNotional: 100,
        percentPriceMultiplierUp: 1.1, percentPriceMultiplierDown: 0.9,
    };
    assert.throws(() => orderFilters.validateOrderFilters({ filters, qty: 0.5, price: 100, symbol: 'X' }), /minimum notional/);
    assert.throws(() => orderFilters.validateOrderFilters({ filters, qty: 11, price: 100, symbol: 'X' }), /maximum quantity/);
    assert.throws(() => orderFilters.validateOrderFilters({ filters, qty: 6, price: 100, symbol: 'X', market: true }), /maximum quantity/);
    assert.throws(() => orderFilters.validateOrderFilters({ filters, qty: 2, price: 120, referencePrice: 100, symbol: 'X' }), /percent-price band/);
    assert.throws(() => orderFilters.validateOrderFilters({ filters, qty: 2, symbol: 'X', market: true, requireNotionalPrice: true }), /minimum notional/);
    assert.equal(orderFilters.validateOrderFilters({ filters, qty: 2, price: 100, referencePrice: 100, symbol: 'X' }), true);
    // Futures market min-notional via reference price.
    assert.throws(() => orderFilters.validateOrderFilters({
        filters, qty: 0.5, referencePrice: 100, symbol: 'X', market: true, requireNotionalPrice: true,
    }), /minimum notional/);
});

test('TERM-30/31: terminal order and amend routes run shared validation', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const orderRoute = server.slice(server.indexOf("'/api/binance/terminal/order'"), server.indexOf("'/api/binance/terminal/close'"));
    assert.match(orderRoute, /validateOrderFilters/);
    assert.match(orderRoute, /marketStepSize/);
    const amend = server.slice(server.indexOf("'/api/binance/terminal/amend'"), server.indexOf("'/api/bybit/proxy'"));
    assert.match(amend, /GET', '\/fapi\/v1\/order'/);
    assert.match(amend, /validateOrderFilters/);
    assert.match(amend, /Only a resting LIMIT order/);
    // TERM-34: units alias honoured, conflict rejected.
    assert.match(server, /quantity and units disagree/);
});

function fakeCtx({ risk, algos, filters }) {
    const calls = [];
    return {
        calls,
        request: async (method, p, params) => {
            calls.push({ method, path: p, params });
            if (p === '/fapi/v2/positionRisk') return risk;
            if (p === '/fapi/v1/openAlgoOrders') return algos;
            if (p === '/fapi/v1/order') return { status: 'FILLED', executedQty: params.quantity, avgPrice: 100 };
            if (p === '/fapi/v1/algoOrder') return {};
            throw new Error(`unexpected ${method} ${p}`);
        },
        getFilters: async () => filters,
        dual: async () => false,
        roundToTick: binance.roundToTick,
        roundDownToStep: binance.roundDownToStep,
        roundUpToStep: binance.roundUpToStep,
        roundProtectionPrice: orderFilters.roundProtectionPrice,
    };
}

test('TERM-53: dust full-close rounds up reduce-only and cleans protection', async () => {
    const ctx = fakeCtx({
        risk: [{ symbol: 'BTCUSDT', positionAmt: '0.0015', entryPrice: '100', markPrice: '100', leverage: '5', positionSide: 'BOTH', liquidationPrice: '82.5' }],
        algos: [{ symbol: 'BTCUSDT', algoId: 7, side: 'SELL', type: 'STOP_MARKET', triggerPrice: '90', reduceOnly: true }],
        filters: { stepSize: 0.001, marketStepSize: 0.001, minQty: 0.001, marketMinQty: 0.001, tickSize: 0.01 },
    });
    const r = await terminalOps.closePositionScoped(ctx, { symbol: 'BTCUSDT', side: 'Buy' });
    const close = ctx.calls.find((c) => c.path === '/fapi/v1/order');
    assert.equal(close.params.quantity, '0.002'); // ceil to step, reduce-only caps at 0.0015
    assert.equal(close.params.reduceOnly, 'true');
    assert.equal(r.dustRemaining, 0);
    assert.ok(ctx.calls.some((c) => c.method === 'DELETE' && c.path === '/fapi/v1/algoOrder'));
});

test('TERM-51: orphan sweep cancels sibling leg, keeps entry stops and live protection', async () => {
    const ctx = fakeCtx({
        risk: [{ symbol: 'ETHUSDT', positionAmt: '1', entryPrice: '100', markPrice: '100', positionSide: 'BOTH' }],
        algos: [
            // TP filled on BTC, SL sibling orphaned:
            { symbol: 'BTCUSDT', algoId: 1, side: 'SELL', type: 'STOP_MARKET', triggerPrice: '90', reduceOnly: true },
            // Live ETH protection:
            { symbol: 'ETHUSDT', algoId: 2, side: 'SELL', type: 'STOP_MARKET', triggerPrice: '90', reduceOnly: true },
            // Pending entry stop (not reduce-only) on BTC: never touched.
            { symbol: 'BTCUSDT', algoId: 3, side: 'BUY', type: 'STOP_MARKET', triggerPrice: '110', reduceOnly: false },
        ],
        filters: { stepSize: 0.001, tickSize: 0.01 },
    });
    const r = await terminalOps.sweepOrphanProtection(ctx);
    assert.deepEqual(r.cancelled, ['1']);
});

test('DASH-25: liquidation price mapped, exact protection types per leg', () => {
    const rows = terminalOps.positionsFromRisk(
        [{ symbol: 'BTCUSDT', positionAmt: '1', entryPrice: '100', markPrice: '110', leverage: '5', positionSide: 'LONG', liquidationPrice: '82.5', unRealizedProfit: '10' }],
        [
            { symbol: 'BTCUSDT', side: 'SELL', positionSide: 'LONG', type: 'TRAILING_STOP_MARKET', triggerPrice: '105' },
            { symbol: 'BTCUSDT', side: 'SELL', positionSide: 'LONG', type: 'STOP_MARKET', triggerPrice: '95' },
            { symbol: 'BTCUSDT', side: 'SELL', positionSide: 'LONG', type: 'TAKE_PROFIT_MARKET', triggerPrice: '120' },
        ],
        false, true,
    );
    assert.equal(rows[0].liquidationPrice, 82.5);
    assert.equal(rows[0].liqPrice, 82.5);
    assert.equal(rows[0].stopLoss, 95); // not the trailing stop
    assert.equal(rows[0].trailingStop, 105);
    assert.equal(rows[0].takeProfit, 120);
});

test('TERM-54: OANDA dependent orders classified as protection', () => {
    const sl = oanda.classifyOandaOrder({ type: 'STOP_LOSS', tradeID: '9' });
    assert.equal(sl.isProtection, true);
    assert.equal(oanda.classifyOandaOrder({ type: 'LIMIT', units: '100' }).isProtection, false);
    const src = fs.readFileSync(path.join(__dirname, '..', 'oanda.js'), 'utf8');
    assert.match(src, /PROTECTION_CANCEL_CONFIRMATION_REQUIRED/);
    assert.match(src, /edit it via the protection editor/);
});

test('TERM-52: amend failure restores original or reports unrecoverable', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'oanda.js'), 'utf8');
    assert.match(src, /originalSpec/);
    assert.match(src, /The original pending order was restored/);
    assert.match(src, /could not be restored/);
    assert.match(src, /originalAlive/);
});

test('DASH-26: grouped OANDA mixed protection and stale pricing', () => {
    const trades = [
        { id: '1', instrument: 'EUR_USD', currentUnits: '1000', price: '1.10', unrealizedPL: '5', marginUsed: '10', stopLossOrder: { price: '1.09' }, takeProfitOrder: { price: '1.12' } },
        { id: '2', instrument: 'EUR_USD', currentUnits: '1000', price: '1.11', unrealizedPL: '5', marginUsed: '10', stopLossOrder: { price: '1.08' } },
    ];
    const [g] = oanda.groupOpenTrades({}, trades, []);
    assert.equal(g.stopLossMixed, true);
    assert.deepEqual(g.stopLossValues.sort(), [1.08, 1.09]);
    assert.equal(g.takeProfitMixed, true); // one trade has none
    assert.equal(g.pricingStale, true);
    assert.equal(g.markPrice, null); // never mark=entry
    const [g2] = oanda.groupOpenTrades({}, trades, [{ symbol: 'EUR_USD', price: 1.115, bid: 1.114, ask: 1.116 }]);
    assert.equal(g2.markPrice, 1.115);
    assert.equal(g2.pricingStale, false);
});

test('SYS-06 prep: kill switches never licence-gated, trading still gated', () => {
    for (const [m, u] of [
        ['POST', '/api/dca/abc/pause'], ['POST', '/api/grid/abc/stop'],
        ['POST', '/api/dca/abc/close-deal'], ['POST', '/api/grid/abc/close-all'],
        ['DELETE', '/api/grid/abc'], ['POST', '/api/strategy/abc/stop'],
        ['POST', '/api/strategy/close-trade/xyz'],
        ['POST', '/api/binance/terminal/close'], ['POST', '/api/oanda/terminal/cancel'],
        ['POST', '/api/demo/terminal/close'], ['POST', '/api/dashboard/close-all'],
    ]) assert.equal(isKillSwitchRequest(m, u), true, `${m} ${u}`);
    for (const [m, u] of [
        ['POST', '/api/dca'], ['POST', '/api/grid/abc/resume'],
        ['POST', '/api/binance/terminal/order'], ['GET', '/api/dca/abc/pause'],
        ['POST', '/api/strategy/abc/activate'],
    ]) assert.equal(isKillSwitchRequest(m, u), false, `${m} ${u}`);
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(server, /isKillSwitchRequest\(req\.method, req\.originalUrl\)/);
});

test('SYS-04 prep: socket/uploads rewrites, health route, env declarations', () => {
    const vercel = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'vercel.json'), 'utf8'));
    const srcs = vercel.routes.map((r) => r.src);
    assert.ok(srcs.includes('/socket.io/(.*)'));
    assert.ok(srcs.includes('/uploads/(.*)'));
    const render = fs.readFileSync(path.join(__dirname, '..', '..', 'render.yaml'), 'utf8');
    assert.match(render, /healthCheckPath: \/api\/health/);
    assert.match(render, /CREDENTIALS_KEY/);
    assert.match(render, /PUBLIC_BASE_URL/);
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(server, /app\.get\('\/api\/health'/);
    assert.match(server, /\[SYS-04\]/);
    // Acceptance gate (owner-blocked): production dests must become https
    // hostname. This assertion documents the remaining SYS-04 gap; it is
    // intentionally NOT asserting https yet.
    const dests = vercel.routes.map((r) => r.dest || '').filter((d) => d.startsWith('http'));
    assert.ok(dests.length > 0);
});

test('SYS-34: grid liquidation sweep covers paused demo, no re-arm', () => {
    const grid = fs.readFileSync(path.join(__dirname, '..', 'gridBot.js'), 'utf8');
    assert.match(grid, /checkDemoLiquidation/);
    assert.match(grid, /status: \{ \$in: \['paused', 'stopped'\] \}, exchangeAccount: 'demo:paper'/);
    assert.match(grid, /ladder will not re-arm/);
    const broker = fs.readFileSync(path.join(__dirname, '..', 'botBroker.js'), 'utf8');
    assert.match(broker, /liquidationPrice: qty && pos/);
});

test('TERM-32: risk_pct + fixed-PnL stop conflict fails closed; OANDA quote rate emitted', () => {
    const fx = require('../utils/forexMath');
    const instrument = { symbol: 'EUR_USD', base: 'EUR', quote: 'USD', pipSize: 0.0001, marginRate: 0.02, lotStep: 1, minSize: 1 };
    const conflict = fx.calculateForexPositionSize({
        entryBlock: { params: { sizeType: 'risk_pct', sizeValue: 1, stopMode: 'pnl', slPnl: 50, slPct: 1 } },
        price: 1.10, balance: 10000, instrument, accountCurrency: 'USD', quoteToAccountRate: 1,
    });
    assert.equal(conflict.units, 0);
    assert.match(conflict.error, /conflicts with fixed-PnL stop/);
    const ok = fx.calculateForexPositionSize({
        entryBlock: { params: { sizeType: 'risk_pct', sizeValue: 1, stopMode: 'percent', slPnl: 50, slPct: 1 } },
        price: 1.10, balance: 10000, instrument, accountCurrency: 'USD', quoteToAccountRate: 1,
    });
    assert.ok(ok.units > 0);
    const mk = (instrumentName, price) => oanda.groupOpenTrades(
        { currency: 'USD', practice: false },
        [{ id: '1', instrument: instrumentName, currentUnits: '1000', price: String(price), unrealizedPL: '0', marginUsed: '10' }],
        [{ symbol: instrumentName, price, bid: price, ask: price }],
    )[0];
    assert.equal(mk('EUR_USD', 1.10).quoteToAccountRate, 1);
    assert.ok(Math.abs(mk('USD_JPY', 150).quoteToAccountRate - 1 / 150) < 1e-12);
    assert.equal(mk('EUR_GBP', 0.85).quoteToAccountRate, null); // cross: unknown, never 1
});
