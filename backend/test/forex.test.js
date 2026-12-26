'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const fx = require('../utils/forexMath');
const oanda = require('../oanda');
const instruments = require('../instruments');
const { detectForexSymbols, detectSymbols } = require('../aiMarketContext');
const webhook = require('../tradingViewWebhook');

const EUR_USD = {
    symbol: 'EUR_USD', assetClass: 'forex', venue: 'oanda', base: 'EUR', quote: 'USD',
    pipSize: 0.0001, tickSize: 0.00001, lotStep: 1, minSize: 1, marginRate: 0.02, maxLeverage: 50,
    displayPrecision: 5, contractSize: 100000,
};
const USD_JPY = {
    ...EUR_USD, symbol: 'USD_JPY', base: 'USD', quote: 'JPY', pipSize: 0.01, tickSize: 0.001,
    displayPrecision: 3,
};

test('normalizeForexSymbol maps OANDA-style names and leaves crypto alone', () => {
    assert.equal(instruments.normalizeForexSymbol('EURUSD'), 'EUR_USD');
    assert.equal(instruments.normalizeForexSymbol('eur/usd'), 'EUR_USD');
    assert.equal(instruments.normalizeForexSymbol('XAUUSD'), 'XAU_USD');
    assert.equal(instruments.normalizeForexSymbol('oanda:GBP_JPY'), 'GBP_JPY');
    assert.equal(instruments.normalizeForexSymbol('not a pair'), '');
    assert.equal(instruments.normalizeSymbol('btcusdt', 'crypto'), 'BTCUSDT');
    assert.equal(instruments.normalizeSymbol('EUR_USD', 'crypto'), 'EURUSD'); // crypto path unchanged
});

test('forex seed includes majors, JPY pairs and metals with non-zero margin rates', () => {
    const eur = instruments.FOREX_SEED.find((i) => i.symbol === 'EUR_USD');
    const jpy = instruments.FOREX_SEED.find((i) => i.symbol === 'USD_JPY');
    const gold = instruments.FOREX_SEED.find((i) => i.symbol === 'XAU_USD');
    assert.ok(eur && jpy && gold);
    assert.equal(eur.pipSize, 0.0001);
    assert.equal(jpy.pipSize, 0.01);
    assert.equal(eur.marginRate, 0.02);
    assert.ok(gold.marginRate > 0);
    assert.equal(eur.displaySymbol, 'EUR/USD');
});

test('FX trading week: closed on weekend, open Monday and Sunday evening UTC', () => {
    const eur = { tradingSessions: instruments.FX_WEEK };
    assert.equal(instruments.isMarketOpen(eur, new Date('2026-12-20T12:00:00Z')), false); // Sunday daytime
    assert.equal(instruments.isMarketOpen(eur, new Date('2026-12-20T22:00:00Z')), true);  // Sunday open
    assert.equal(instruments.isMarketOpen(eur, new Date('2026-12-21T10:00:00Z')), true);  // Monday
    assert.equal(instruments.isMarketOpen(eur, new Date('2026-12-26T10:00:00Z')), false); // Saturday
    assert.equal(instruments.isMarketOpen(eur, new Date('2026-12-25T22:00:00Z')), false); // Friday after close
    assert.equal(instruments.isMarketOpen({ tradingSessions: null }, new Date('2026-12-20T12:00:00Z')), true); // crypto
});

test('risk_pct sizing: EUR_USD, $10k account, 1% risk, 20-pip stop -> 50,000 units', () => {
    const entryBlock = {
        type: 'ENTER_POSITION',
        params: { direction: 'long', sizeType: 'risk_pct', sizeValue: 1, stopMode: 'percent', slPct: 0.185185, tpMode: 'rr', tpRr: 2 },
    };
    // 0.185185% of 1.08 = 0.002000 (20 pips)
    const sized = fx.calculateForexPositionSize({
        entryBlock, price: 1.08, atr: 0, balance: 10000, instrument: EUR_USD, accountCurrency: 'USD', quoteToAccountRate: 1,
    });
    assert.equal(sized.units, 50000);
    assert.ok(Math.abs(sized.marginRequired - 1080) < 1e-6);
    assert.ok(Math.abs(sized.riskAmount - 100) < 1e-9);
    assert.ok(Math.abs(sized.stopDistancePips - 20) < 1e-3);
});

test('risk_pct sizing on USD_JPY converts JPY pip value to a USD account', () => {
    // $10k, 1% risk = $100. Stop = 20 pips = 0.20 JPY per USD.
    // Per-unit risk in USD = 0.20 * (1/150) = 0.0013333 -> 75,000 units.
    const entryBlock = {
        type: 'ENTER_POSITION',
        params: { direction: 'long', sizeType: 'risk_pct', sizeValue: 1, stopMode: 'atr', atrMult: 1, tpMode: 'rr', tpRr: 2 },
    };
    const sized = fx.calculateForexPositionSize({
        entryBlock, price: 150, atr: 0.20, balance: 10000, instrument: USD_JPY, accountCurrency: 'USD', quoteToAccountRate: 1 / 150,
    });
    assert.equal(sized.units, 75000);
    assert.ok(Math.abs(sized.riskAmount - 100) < 1e-9);
});

test('pct_capital / fixed margin sizing uses OANDA marginRate and rounds down to lot step', () => {
    const block = { type: 'ENTER_POSITION', params: { sizeType: 'pct_capital', sizeValue: 10 } }; // $1,000 margin
    // margin per unit = 1.08 * 0.02 = 0.0216 -> 46,296.29 units -> floor 46,296
    const sized = fx.calculateForexPositionSize({
        entryBlock: block, price: 1.08, atr: 0, balance: 10000, instrument: EUR_USD, accountCurrency: 'USD', quoteToAccountRate: 1,
    });
    assert.equal(sized.units, 46296);
    const fixed = fx.calculateForexPositionSize({
        entryBlock: { type: 'ENTER_POSITION', params: { sizeType: 'fixed_usdt', sizeValue: 216 } },
        price: 1.08, atr: 0, balance: 10000, instrument: EUR_USD, accountCurrency: 'USD', quoteToAccountRate: 1,
    });
    assert.equal(fixed.units, 10000);
});

test('roundUnits respects minSize and fractional lot steps', () => {
    assert.equal(fx.roundUnits(0.4, { lotStep: 1, minSize: 1 }), 0);
    assert.equal(fx.roundUnits(999.99, { lotStep: 1, minSize: 1 }), 999);
    assert.equal(fx.roundUnits(1.239, { lotStep: 0.1, minSize: 0.1 }), 1.2);
});

test('resolveForexProtection: percent + RR, and fixed PnL in account currency', () => {
    const rr = fx.resolveForexProtection({
        side: 'Buy', price: 1.08, atr: 0.001, units: 50000, quoteToAccountRate: 1,
        entryBlock: { type: 'ENTER_POSITION', params: { stopMode: 'percent', slPct: 1, tpMode: 'rr', tpRr: 2 } },
    });
    assert.ok(Math.abs(rr.sl - 1.0692) < 1e-9);
    assert.ok(Math.abs(rr.tp - 1.1016) < 1e-9);

    const pnl = fx.resolveForexProtection({
        side: 'Sell', price: 1.08, atr: 0, units: 25000, quoteToAccountRate: 1,
        entryBlock: { type: 'ENTER_POSITION', params: { stopMode: 'pnl', slPnl: 50, tpMode: 'pnl', tpPnl: 100 } },
    });
    assert.ok(Math.abs(pnl.sl - 1.082) < 1e-9);
    assert.ok(Math.abs(pnl.tp - 1.076) < 1e-9);

    // Short with ATR stop / ATR target.
    const atr = fx.resolveForexProtection({
        side: 'Sell', price: 150, atr: 0.2, units: 10000, quoteToAccountRate: 1 / 150,
        entryBlock: { type: 'ENTER_POSITION', params: { stopMode: 'atr', atrMult: 2, tpMode: 'atr', tpAtrMult: 3 } },
    });
    assert.ok(Math.abs(atr.sl - 150.4) < 1e-9);
    assert.ok(Math.abs(atr.tp - 149.4) < 1e-9);
});

test('margin and PnL helpers use account-currency conversion', () => {
    // EUR_USD 10,000 units at 1.08, 2% margin = 216 USD
    assert.ok(Math.abs(fx.estimateForexMargin({ units: 10000, price: 1.08, instrument: EUR_USD, accountCurrency: 'USD', quoteToAccountRate: 1 }) - 216) < 1e-9);
    // Buy 10,000 EUR_USD at 1.08, sell at 1.0810 -> +10 USD
    assert.ok(Math.abs(fx.estimateForexPnl({ side: 'Buy', entryPrice: 1.08, exitPrice: 1.081, units: 10000, quoteToAccountRate: 1 }) - 10) < 1e-9);
    // USD_JPY short 10,000 at 150 -> 149.80 = +0.20 JPY/unit * 10000 = 2000 JPY = $13.333...
    assert.ok(Math.abs(fx.estimateForexPnl({ side: 'Sell', entryPrice: 150, exitPrice: 149.8, units: 10000, quoteToAccountRate: 1 / 150 }) - 13.3333333333) < 1e-6);
    assert.ok(Math.abs(fx.pipsBetween(1.08, 1.082, EUR_USD) - 20) < 1e-9);
});

test('OANDA mapping helpers', () => {
    assert.equal(oanda.granularityFor('15m'), 'M15');
    assert.equal(oanda.granularityFor('1h'), 'H1');
    assert.equal(oanda.granularityFor('4h'), 'H4');
    assert.equal(oanda.granularityFor('1d'), 'D');
    assert.equal(oanda.granularityFor('1w'), 'W');
    assert.throws(() => oanda.granularityFor('3m'), /does not support/);

    const raw = { name: 'EUR_USD', type: 'CURRENCY', displayName: 'EUR/USD', pipLocation: -4, displayPrecision: 5, tradeUnitsPrecision: 0, minimumTradeSize: '1', marginRate: '0.05' };
    const mapped = oanda.normalizeOandaInstrument(raw, { spreadPips: 1.1 });
    assert.equal(mapped.symbol, 'EUR_USD');
    assert.equal(mapped.pipSize, 0.0001);
    assert.equal(mapped.tickSize, 0.00001);
    assert.equal(mapped.minSize, 1);
    assert.equal(mapped.marginRate, 0.05);
    assert.equal(mapped.maxLeverage, 20);
    assert.equal(mapped.spreadPips, 1.1);
    assert.equal(mapped.displaySymbol, 'EUR/USD');
    assert.ok(mapped.tradingSessions && mapped.tradingSessions.mon);

    const gold = oanda.normalizeOandaInstrument({ name: 'XAU_USD', type: 'METAL', displayName: 'XAU/USD', pipLocation: -1, displayPrecision: 2, marginRate: '0.1' });
    assert.equal(gold.pipSize, 0.1);
    assert.equal(gold.tickSize, 0.01);

    const parsed = oanda.parseCandles({
        candles: [
            { complete: true, volume: 12, time: '2026-12-18T10:00:00.000000000Z', mid: { o: '1.08', h: '1.081', l: '1.079', c: '1.0805' } },
            { complete: false, volume: 3, time: '2026-12-18T10:05:00.000000000Z', mid: { o: '1.0805', h: '1.0808', l: '1.0802', c: '1.0806' } },
        ],
    });
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0].time, Date.parse('2026-12-18T10:00:00Z'));
    assert.equal(parsed[0].complete, true);
    assert.equal(parsed[1].close, 1.0806);
    assert.equal(parsed[1].complete, false);

    const price = oanda._internal.normalizePrice({ instrument: 'EUR_USD', bid: '1.0800', ask: '1.08012', time: '2026-12-18T10:00:00Z' }, EUR_USD);
    assert.equal(price.price, 1.08006);
    assert.ok(Math.abs(price.spreadPips - 1.2) < 1e-9);
});

test('OANDA fill parsing + order error detection', () => {
    const data = {
        lastTransactionID: '6368',
        orderCreateTransaction: { id: '6367', type: 'MARKET_ORDER', units: '1000', time: '2026-12-18T10:00:00Z' },
        orderFillTransaction: {
            id: '6368', orderID: '6367', instrument: 'EUR_USD', units: '1000', price: '1.08024', pl: '0', time: '2026-12-18T10:00:00.2Z',
            tradeOpened: { tradeID: '6368', units: '1000', price: '1.08024' },
        },
    };
    const parsed = oanda._internal.parseFillResult(data);
    assert.equal(parsed.status, 'FILLED');
    assert.equal(parsed.orderId, '6367');
    assert.equal(parsed.tradeId, '6368');
    assert.equal(parsed.price, 1.08024);
    assert.equal(parsed.units, 1000);

    const pending = oanda._internal.parseFillResult({ orderCreateTransaction: { id: '7001', type: 'LIMIT_ORDER', units: '-500', price: '1.0750', time: '2026-12-18T10:00:00Z' } });
    assert.equal(pending.status, 'PENDING');
    assert.equal(pending.orderId, '7001');
    assert.equal(pending.tradeId, null);
    assert.equal(pending.units, 500);

    assert.throws(() => oanda._internal.orderFillError({ orderCancelTransaction: { reason: 'TAKE_PROFIT_ON_FILL_LOSS' } }), /TAKE_PROFIT_ON_FILL_LOSS/);
    assert.throws(() => oanda._internal.orderFillError({ errorMessage: 'Insufficient margin' }), /Insufficient margin/);
});

test('TradingView webhook normalization accepts OANDA pair tickers', () => {
    assert.equal(webhook.__test.normalizeSymbol('EURUSD'), 'EUR_USD');
    assert.equal(webhook.__test.normalizeSymbol('OANDA:EURUSD'), 'EUR_USD');
    assert.equal(webhook.__test.normalizeSymbol('XAUUSD'), 'XAU_USD');
    assert.equal(webhook.__test.normalizeSymbol('BTCUSDT'), 'BTCUSDT');
    assert.equal(webhook.__test.normalizeSymbol('EUR_USD'), 'EUR_USD');
});

test('AI market context detects forex pairs/metal aliases, leaves crypto detector intact', () => {
    assert.deepEqual(detectForexSymbols('Analyse EUR/USD on 15m'), ['EUR_USD']);
    assert.deepEqual(detectForexSymbols('what is gold doing today?'), ['XAU_USD']);
    assert.deepEqual(detectForexSymbols('gbpjpy and eurusd'), ['GBP_JPY', 'EUR_USD']);
    assert.deepEqual(detectForexSymbols('Should I buy bitcoin?'), []);
    assert.deepEqual(detectSymbols('Analyse BTC on 4h'), ['BTC']);
});

test('free forex data maps OANDA symbols to Yahoo Finance tickers', () => {
    const forexData = require('../forexData');
    assert.equal(forexData.yahooTicker('EUR_USD'), 'EURUSD=X');
    assert.equal(forexData.yahooTicker('usd/jpy'), 'USDJPY=X');
    assert.equal(forexData.yahooTicker('GBP_JPY'), 'GBPJPY=X');
    assert.equal(forexData.yahooTicker('XAU_USD'), 'GC=F');
    assert.equal(forexData.yahooTicker('XAG_USD'), 'SI=F');
    assert.throws(() => forexData.yahooTicker('BTCUSDT'));
    assert.equal(forexData.normalizeTf('60m'), '1h');
    assert.equal(forexData.normalizeTf('15m'), '15m');
    assert.equal(forexData.normalizeTf('3m'), '');
    assert.equal(forexData.lookbackDays('15m'), 59);
});

test('Yahoo candle cleanup drops the trailing placeholder bar and aggregates 4h', () => {
    const forexData = require('../forexData');
    const base = 1766102400000; // aligned to 1h and 4h
    const hour = 3600000;
    const result = {
        timestamp: [base, base + hour, base + 2 * hour, base + 3 * hour, base + 3 * hour + 59 * 60000].map((ms) => ms / 1000),
        indicators: {
            quote: [{
                open: [1.00, 1.05, 1.15, 1.12, 1.25],
                high: [1.10, 1.20, 1.18, 1.30, 1.25],
                low: [0.99, 1.04, 1.10, 1.11, 1.25],
                close: [1.05, 1.15, 1.12, 1.25, 1.25],
                volume: [0, 0, 0, 0, 0],
            }],
        },
    };
    const hourly = forexData._internal.rawBarsFromChart(result, '1h');
    assert.equal(hourly.length, 4);
    assert.equal(hourly[3].time, base + 3 * hour);
    // 4h output bars are built from 60m bars in getCandlesRange().
    const fourHour = forexData._internal.aggregateCandles(hourly, 4 * hour);
    assert.equal(fourHour.length, 1);
    assert.deepEqual(fourHour[0], { time: base, open: 1.00, high: 1.30, low: 0.99, close: 1.25, volume: 0 });
});

test('forex market data provider is free and needs no OANDA store', () => {
    const { getMarketDataProvider, ForexMarketDataProvider, BinanceMarketDataProvider } = require('../marketData');
    const fxProvider = getMarketDataProvider({ venue: 'oanda' });
    assert.ok(fxProvider instanceof ForexMarketDataProvider);
    assert.equal(fxProvider.source, 'yahoo');
    assert.ok(getMarketDataProvider({ venue: 'binance' }) instanceof BinanceMarketDataProvider);
});
