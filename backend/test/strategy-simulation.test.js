'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const ind = require('../utils/indicators');
const { __test } = require('../strategyBot');
const {
    evaluateFilterBlocks, evaluateConditionBlocks, resolveProtection, findExitAction,
} = __test;

function makeCandles(count = 420) {
    let seed = 987654321;
    const random = () => {
        seed = (1664525 * seed + 1013904223) >>> 0;
        return seed / 0x100000000;
    };
    const candles = [];
    let price = 100;
    for (let i = 0; i < count; i++) {
        const open = price;
        const drift = Math.sin(i / 17) * 1.4 + Math.sin(i / 5) * 0.55 + (i > 260 ? 0.035 : 0) + (random() - 0.5) * 0.5;
        const close = Math.max(1, open + drift);
        const high = Math.max(open, close) + random() * 1.1;
        const low = Math.min(open, close) - random() * 1.1;
        candles.push({ time: i * 300000, open, high, low, close, volume: 500 + random() * 2500 });
        price = close;
    }
    return candles;
}

function trendFromCloses(closes) {
    const ema12 = ind.calcEMASeries(closes, 12).at(-1);
    const ema26 = ind.calcEMASeries(closes, 26).at(-1);
    const diff = (ema12 - ema26) / ema26;
    return diff > 0.002 ? 'bullish' : diff < -0.002 ? 'bearish' : 'neutral';
}

function makeIndicators(candles, bias) {
    const closes = candles.map((c) => c.close);
    const trend = trendFromCloses(closes);
    return {
        price: closes.at(-1),
        rsi: ind.calcRSI(closes, 14),
        prevRsi: ind.calcRSI(closes.slice(0, -1), 14),
        macd: ind.calcMACD(closes),
        atr: ind.calcATR(candles, 14),
        emas: Object.fromEntries(
            [9, 12, 21, 26, 50, 200].map((period) => [period, ind.calcEMASeries(closes, period).at(-1)])
        ),
        smas: Object.fromEntries(
            [9, 21, 50, 200].map((period) => [period, ind.calcSMASeries(closes, period).at(-1)])
        ),
        bb: ind.calcBollingerBands(closes, 20, 2),
        volumeRatio: ind.calcVolumeRatio(candles, 20),
        stoch: ind.calcStochastic(candles, 14, 3),
        adx: ind.calcADX(candles, 14),
        supertrend: ind.calcSupertrend(candles, 10, 3),
        ichimoku: ind.calcIchimoku(candles, 9, 26, 52),
        vwap: ind.calcVWAP(candles, 20),
        stochRsi: ind.calcStochRSI(candles, 14, 14, 3, 3),
        cci: ind.calcCCI(candles, 20),
        williamsR: ind.calcWilliamsR(candles, 14),
        mfi: ind.calcMFI(candles, 14),
        obv: ind.calcOBV(candles, 20),
        psar: ind.calcPSAR(candles, 0.02, 0.2),
        trend4h: trend,
        trend1h: trend,
        trendMtf: { '1h': trend, '4h': trend },
        tradeDir: bias,
        candles5m: candles,
    };
}

function simulate(strategy, candles, startIndex = 140, signalAt = null) {
    let position = null;
    const trades = [];

    for (let i = startIndex; i < candles.length; i++) {
        const history = candles.slice(0, i + 1);
        const indicators = makeIndicators(history, strategy.bias || 'bullish');
        if (signalAt === i) {
            indicators.externalSignals = [{
                _id: 'sim-signal',
                action: 'buy',
                signal: 'squeeze',
                receivedAt: new Date(),
                expiresAt: new Date(Date.now() + 10 * 60000),
                consumedAt: null,
            }];
        }
        const candle = candles[i];

        if (position) {
            const long = position.side === 'LONG';
            let exitPrice = null;
            let reason = null;

            if (long) {
                if (position.sl != null && candle.low <= position.sl) { exitPrice = position.sl; reason = 'sl'; }
                else if (position.tp != null && candle.high >= position.tp) { exitPrice = position.tp; reason = 'tp'; }
            } else {
                if (position.sl != null && candle.high >= position.sl) { exitPrice = position.sl; reason = 'sl'; }
                else if (position.tp != null && candle.low <= position.tp) { exitPrice = position.tp; reason = 'tp'; }
            }

            indicators.tradeDir = long ? 'bullish' : 'bearish';

            if (!reason && strategy.exitConditions?.length) {
                indicators._logMsgs = [];
                if (evaluateConditionBlocks(strategy.exitConditions, indicators)) {
                    exitPrice = candle.close;
                    reason = 'exit-rule';
                }
                indicators._logMsgs = [];
            }

            if (!reason) {
                indicators._logMsgs = [];
                const exitAction = findExitAction(strategy.ifBlocks || [], indicators);
                indicators._logMsgs = [];
                if (exitAction) {
                    exitPrice = candle.close;
                    reason = 'exit-action';
                }
            }

            if (reason) {
                position.exitIndex = i;
                position.exitPrice = exitPrice;
                position.reason = reason;
                position.exitIndicators = indicators;
                position.pnl = (exitPrice - position.entryPrice) * (long ? 1 : -1) * position.qty;
                trades.push(position);
                position = null;
            }
            continue;
        }

        for (let blockIndex = 0; blockIndex < strategy.ifBlocks.length; blockIndex++) {
            const ifBlock = strategy.ifBlocks[blockIndex];
            const actions = ifBlock.actions || [];
            const entry = actions.find((b) => ['ENTER_LONG', 'ENTER_SHORT'].includes(b.type));

            indicators.tradeDir = entry?.type === 'ENTER_SHORT' ? 'bearish' : 'bullish';
            indicators._logMsgs = [];
            const filtersPass = evaluateFilterBlocks(strategy.filters || [], indicators);
            indicators._logMsgs = [];
            if (!filtersPass) continue;

            indicators._logMsgs = [];
            const conditionsMet = ifBlock.type === 'else'
                ? true
                : evaluateConditionBlocks(ifBlock.conditions || [], indicators);
            indicators._logMsgs = [];
            if (!conditionsMet) continue;

            // A matched branch without an entry (or an alert-only branch)
            // ends the IF/ELSE chain, just like the live scan loop.
            if (!entry || actions.some((b) => b.type === 'ALERT_ONLY')) break;

            const side = entry.type === 'ENTER_LONG' ? 'LONG' : 'SHORT';
            const signal = indicators.externalSignals?.[0] || null;
            const { sl, tp } = resolveProtection(
                side === 'LONG' ? 'Buy' : 'Sell',
                candle.close,
                indicators.atr,
                actions,
                signal
            );
            position = {
                entryIndex: i,
                entryPrice: candle.close,
                side,
                qty: 1,
                sl,
                tp,
                conditionsMet,
                filtersPassed: true,
                indicatorsAtEntry: indicators,
                entryBlockIndex: blockIndex,
            };
            break;
        }
    }

    return { trades, openPosition: position };
}

const longActions = (sl = 1.5, tp = 3) => [
    { type: 'ENTER_LONG', params: {} },
    { type: 'STOP_LOSS', params: { type: 'points', value: sl } },
    { type: 'TAKE_PROFIT', params: { type: 'points', value: tp } },
    { type: 'POSITION_SIZE', params: { type: 'pct_capital', value: 1 } },
];

const shortActions = (sl = 1.5, tp = 3) => [
    { type: 'ENTER_SHORT', params: {} },
    { type: 'STOP_LOSS', params: { type: 'points', value: sl } },
    { type: 'TAKE_PROFIT', params: { type: 'points', value: tp } },
    { type: 'POSITION_SIZE', params: { type: 'pct_capital', value: 1 } },
];

test('different strategies take trades only when their rules are true', () => {
    const candles = makeCandles();

    const strategies = {
        rsiReversion: {
            bias: 'bullish',
            filters: [],
            ifBlocks: [{
                type: 'if',
                conditions: [{ type: 'RSI', params: { period: 14, condition: '<', value: 32 } }],
                actions: [
                    { type: 'ENTER_LONG', params: {} },
                    { type: 'STOP_LOSS', params: { type: 'points', value: 1.5 } },
                    { type: 'TAKE_PROFIT', params: { type: 'points', value: 3 } },
                    { type: 'POSITION_SIZE', params: { type: 'pct_capital', value: 1 } },
                ],
            }],
            exitConditions: [],
        },
        emaTrend: {
            bias: 'bullish',
            filters: [{ type: 'ADX', params: { period: 14, condition: '>', value: 8 } }],
            ifBlocks: [{
                type: 'if',
                conditions: [{ type: 'EMA_CROSS', params: { maType: 'EMA', fastPeriod: 12, slowPeriod: 26, direction: 'above' } }],
                actions: [
                    { type: 'ENTER_LONG', params: {} },
                    { type: 'STOP_LOSS', params: { type: 'points', value: 2 } },
                    { type: 'TAKE_PROFIT', params: { type: 'points', value: 4 } },
                    { type: 'POSITION_SIZE', params: { type: 'pct_capital', value: 1 } },
                ],
            }],
            exitConditions: [],
        },
        bollingerReversion: {
            bias: 'bullish',
            filters: [{ type: 'ADX', params: { period: 14, condition: '>', value: 5 } }],
            ifBlocks: [{
                type: 'if',
                conditions: [{ type: 'BB', params: { period: 20, condition: 'below_lower' } }],
                actions: [
                    { type: 'ENTER_LONG', params: {} },
                    { type: 'STOP_LOSS', params: { type: 'points', value: 1 } },
                    { type: 'TAKE_PROFIT', params: { type: 'points', value: 2 } },
                    { type: 'POSITION_SIZE', params: { type: 'pct_capital', value: 1 } },
                ],
            }],
            exitConditions: [],
        },
        supertrendVwap: {
            bias: 'bullish',
            filters: [{ type: 'SUPERTREND', params: { period: 10, multiplier: 3, condition: 'bullish' } }],
            ifBlocks: [{
                type: 'if',
                conditions: [
                    { type: 'VWAP', params: { period: 20, condition: 'above' } },
                    { type: 'STOCH_RSI', params: { condition: 'k_below', value: 45, value2: 45 } },
                ],
                actions: [
                    { type: 'ENTER_LONG', params: {} },
                    { type: 'STOP_LOSS', params: { type: 'points', value: 1.5 } },
                    { type: 'TAKE_PROFIT', params: { type: 'points', value: 3 } },
                    { type: 'POSITION_SIZE', params: { type: 'pct_capital', value: 1 } },
                ],
            }],
            exitConditions: [],
        },
        shortTrend: {
            bias: 'bearish',
            filters: [{ type: 'TREND_ALIGN', params: { tfA: '1h', tfB: '4h', alignment: 'full' } }],
            ifBlocks: [{
                type: 'if',
                conditions: [
                    { type: 'EMA_CROSS', params: { maType: 'EMA', fastPeriod: 12, slowPeriod: 26, direction: 'below' } },
                    { type: 'PSAR', params: { condition: 'bearish' } },
                ],
                actions: shortActions(),
            }],
            exitConditions: [],
        },
        macdMomentum: {
            bias: 'bullish',
            filters: [{ type: 'ADX', params: { period: 14, condition: '>', value: 8 } }],
            ifBlocks: [{
                type: 'if',
                conditions: [
                    { type: 'MACD_CROSS', params: { direction: 'bullish' } },
                    { type: 'MACD_HIST', params: { condition: 'above' } },
                ],
                actions: longActions(),
            }],
            exitConditions: [],
        },
        stochDip: {
            bias: 'bullish',
            filters: [],
            ifBlocks: [{
                type: 'if',
                conditions: [
                    { type: 'STOCHASTIC', params: { kPeriod: 14, dPeriod: 3, condition: 'k_below', value: 30 } },
                    { type: 'STOCH_RSI', params: { rsiPeriod: 14, stochPeriod: 14, kPeriod: 3, dPeriod: 3, condition: 'k_below', value: 45 } },
                ],
                actions: longActions(),
            }],
            exitConditions: [],
        },
        ichimokuTrend: {
            bias: 'bullish',
            filters: [],
            ifBlocks: [{
                type: 'if',
                conditions: [
                    { type: 'ICHIMOKU', params: { tenkan: 9, kijun: 26, senkouB: 52, condition: 'above_cloud' } },
                    { type: 'DMI', params: { period: 14, direction: 'bullish' } },
                ],
                actions: longActions(),
            }],
            exitConditions: [],
        },
        psarCci: {
            bias: 'bullish',
            filters: [],
            ifBlocks: [{
                type: 'if',
                conditions: [
                    { type: 'PSAR', params: { condition: 'bullish' } },
                    { type: 'CCI', params: { period: 20, condition: 'above', value: 0 } },
                ],
                actions: longActions(),
            }],
            exitConditions: [],
        },
        volumeObv: {
            bias: 'bullish',
            filters: [{ type: 'VOLUME_SPIKE', params: { multiplier: 1.05 } }],
            ifBlocks: [{
                type: 'if',
                conditions: [{ type: 'OBV', params: { emaPeriod: 20, condition: 'rising' } }],
                actions: longActions(),
            }],
            exitConditions: [],
        },
        williamsMfi: {
            bias: 'bullish',
            filters: [],
            ifBlocks: [{
                type: 'if',
                conditions: [
                    { type: 'WILLIAMS_R', params: { period: 14, condition: 'below', value: -70 } },
                    { type: 'MFI', params: { period: 14, condition: 'below', value: 30 } },
                ],
                actions: longActions(),
            }],
            exitConditions: [],
        },
        mtfBreakout: {
            bias: 'bullish',
            filters: [],
            ifBlocks: [{
                type: 'if',
                conditions: [
                    { type: 'TREND_MTF', params: { timeframe: '4h', direction: 'bullish' } },
                    { type: 'HIGHER_HIGH', params: {} },
                ],
                actions: longActions(),
            }],
            exitConditions: [],
        },
        rsiCrossFiltered: {
            bias: 'bullish',
            filters: [
                { type: 'ATR', params: { period: 14, condition: '>', value: 0.1 } },
                { type: 'TRADING_HOURS', params: { startHour: 0, endHour: 23 } },
                { type: 'DAY_OF_WEEK', params: { days: 'Sun,Mon,Tue,Wed,Thu,Fri,Sat' } },
            ],
            ifBlocks: [{
                type: 'if',
                conditions: [{ type: 'RSI_CROSS', params: { period: 14, level: 50, direction: 'cross_above' } }],
                actions: longActions(),
            }],
            exitConditions: [],
        },
        priceEmaTrend: {
            bias: 'bullish',
            filters: [{ type: 'PRICE_EMA', params: { maType: 'EMA', period: 50, direction: 'above' } }],
            ifBlocks: [{
                type: 'if',
                conditions: [
                    { type: 'RSI', params: { period: 14, condition: '>', value: 55 } },
                    { type: 'MACD_HIST', params: { condition: 'above' } },
                ],
                actions: longActions(),
            }],
            exitConditions: [],
        },
        trend1hPullback: {
            bias: 'bullish',
            filters: [{ type: 'TREND_1H', params: { direction: 'bullish' } }],
            ifBlocks: [{
                type: 'if',
                conditions: [{ type: 'RSI', params: { period: 14, condition: '<', value: 40 } }],
                actions: longActions(),
            }],
            exitConditions: [],
        },
        resistanceBreakout: {
            bias: 'bullish',
            filters: [],
            ifBlocks: [{
                type: 'if',
                conditions: [
                    { type: 'NEAR_RESISTANCE', params: { pct: 2 } },
                    { type: 'RSI', params: { period: 14, condition: '>', value: 55 } },
                    { type: 'TREND_4H', params: { direction: 'bullish' } },
                ],
                actions: longActions(),
            }],
            exitConditions: [],
        },
        exitAction: {
            bias: 'bullish',
            filters: [],
            ifBlocks: [
                {
                    type: 'if',
                    conditions: [{ type: 'RSI', params: { period: 14, condition: '<', value: 40 } }],
                    actions: longActions(50, 100),
                },
                {
                    type: 'if',
                    conditions: [{ type: 'RSI', params: { period: 14, condition: '>', value: 60 } }],
                    actions: [{ type: 'EXIT_POSITION', params: {} }],
                },
            ],
            exitConditions: [],
        },
    };

    const results = {};
    for (const [name, strategy] of Object.entries(strategies)) {
        const result = simulate(strategy, candles);
        results[name] = result;
        const entries = [...result.trades, ...(result.openPosition ? [result.openPosition] : [])];
        assert.ok(entries.length > 0, `${name}: expected at least one entry`);

        for (const trade of entries) {
            assert.ok(trade.entryIndex >= 140, `${name}: entry before warm-up`);
            const dir = trade.side === 'LONG' ? 'bullish' : 'bearish';
            const entryInd = { ...trade.indicatorsAtEntry, tradeDir: dir, _logMsgs: [] };

            // Re-check the exact production rules on the entry bar.
            assert.ok(
                evaluateFilterBlocks(strategy.filters || [], entryInd),
                `${name}: a filter was false on the entry bar`
            );
            const block = strategy.ifBlocks[trade.entryBlockIndex];
            assert.ok(block, `${name}: entry block missing`);
            assert.ok(
                evaluateConditionBlocks(block.conditions || [], entryInd),
                `${name}: entry conditions were false on the entry bar`
            );

            if (!trade.exitIndex) continue;

            assert.ok(['tp', 'sl', 'exit-rule', 'exit-action'].includes(trade.reason), `${name}: invalid exit reason`);
            assert.ok(Number.isFinite(trade.exitPrice), `${name}: exit price missing`);
            assert.ok(Number.isFinite(trade.pnl), `${name}: pnl missing`);
            assert.ok(trade.entryIndex < trade.exitIndex, `${name}: exit before entry`);

            if (trade.reason === 'sl') assert.equal(trade.exitPrice, trade.sl, `${name}: SL exit price`);
            if (trade.reason === 'tp') assert.equal(trade.exitPrice, trade.tp, `${name}: TP exit price`);

            const exitInd = { ...trade.exitIndicators, tradeDir: dir, _logMsgs: [] };
            if (trade.reason === 'exit-rule') {
                assert.ok(
                    evaluateConditionBlocks(strategy.exitConditions, exitInd),
                    `${name}: exit-rule was false on the exit bar`
                );
            }
            if (trade.reason === 'exit-action') {
                assert.ok(
                    findExitAction(strategy.ifBlocks, exitInd),
                    `${name}: exit-action was false on the exit bar`
                );
            }

            const expectedPositive = trade.side === 'LONG' ? trade.exitPrice > trade.entryPrice : trade.exitPrice < trade.entryPrice;
            assert.equal(trade.pnl > 0, expectedPositive, `${name}: pnl direction does not match price movement`);
        }

        // Spot-check the indicator conditions that define each strategy.
        const first = entries[0];
        const entryInd = first.indicatorsAtEntry;
        if (name === 'rsiReversion') assert.ok(entryInd.rsi < 32, 'rsiReversion entry RSI');
        if (name === 'emaTrend') assert.ok(entryInd.emas[12] > entryInd.emas[26] && entryInd.adx.adx > 8, 'emaTrend entry filters');
        if (name === 'bollingerReversion') assert.ok(entryInd.price < entryInd.bb.lower, 'bollingerReversion entry band');
        if (name === 'supertrendVwap') {
            assert.equal(entryInd.supertrend.direction, 'bullish', 'supertrendVwap entry Supertrend');
            assert.ok(entryInd.price > entryInd.vwap.value, 'supertrendVwap entry VWAP');
        }
        if (name === 'shortTrend') assert.equal(first.side, 'SHORT', 'shortTrend side');
        if (name === 'stochDip') assert.ok(entryInd.stoch.k < 30 && entryInd.stochRsi.k < 45, 'stochDip entry indicators');
        if (name === 'ichimokuTrend') assert.ok(entryInd.price > Math.max(entryInd.ichimoku.cloudA, entryInd.ichimoku.cloudB) && entryInd.adx.plusDI > entryInd.adx.minusDI, 'ichimokuTrend entry indicators');
        if (name === 'psarCci') assert.ok(entryInd.psar.trendUp === true && entryInd.cci.value > 0, 'psarCci entry indicators');
        if (name === 'volumeObv') assert.ok(entryInd.volumeRatio >= 1.05 && entryInd.obv.obv > entryInd.obv.prevObv, 'volumeObv entry indicators');
        if (name === 'williamsMfi') assert.ok(entryInd.williamsR.value < -70 && entryInd.mfi.value < 30, 'williamsMfi entry indicators');
    }

    assert.ok(
        results.exitAction.trades.some((trade) => trade.reason === 'exit-action'),
        'exitAction: at least one trade must close through an EXIT_POSITION action'
    );
});

test('lower-low breakdown enters on a constructed lower swing low', () => {
    const candles = makeCandles();
    const setBar = (i, low) => {
        candles[i] = {
            time: i * 300000,
            open: low + 2,
            high: low + 3,
            low,
            close: low + 1.5,
            volume: 1000,
        };
    };
    // Two local lows: 90 at bar 240, then a lower low of 80 at bar 250.
    for (const i of [238, 239, 241, 242, 248, 249, 251, 252]) setBar(i, 100);
    setBar(240, 90);
    setBar(250, 80);

    const strategy = {
        bias: 'bearish',
        filters: [],
        ifBlocks: [{
            type: 'if',
            conditions: [{ type: 'LOWER_LOW', params: {} }],
            actions: shortActions(),
        }],
        exitConditions: [],
    };

    const result = simulate(strategy, candles, 160);
    const entries = [...result.trades, ...(result.openPosition ? [result.openPosition] : [])];
    // A swing low needs two right-hand candles, so the bar-250 low is
    // confirmed at bar 252; that is the first bar where the rule can fire.
    const entry = entries.find((trade) => trade.entryIndex === 252);
    assert.ok(entry, 'lower swing low must produce a short entry');
    assert.equal(entry.side, 'SHORT');
});

test('candle pattern plus support enters on a constructed hammer at support', () => {
    const candles = makeCandles();
    const i = 250;
    const recentLow = Math.min(...candles.slice(200, i).map((c) => c.low));
    // Body 0.10, lower wick 0.50, upper wick 0.02, sitting at the recent low.
    candles[i] = {
        time: i * 300000,
        open: recentLow + 0.40,
        high: recentLow + 0.52,
        low: recentLow - 0.10,
        close: recentLow + 0.50,
        volume: 1200,
    };

    const strategy = {
        bias: 'bullish',
        filters: [],
        ifBlocks: [{
            type: 'if',
            conditions: [
                { type: 'CANDLE_PATTERN', params: { pattern: 'hammer' } },
                { type: 'NEAR_SUPPORT', params: { pct: 5 } },
            ],
            actions: longActions(),
        }],
        exitConditions: [],
    };

    const result = simulate(strategy, candles, 160);
    const entries = [...result.trades, ...(result.openPosition ? [result.openPosition] : [])];
    const entry = entries.find((trade) => trade.entryIndex === i);
    assert.ok(entry, 'hammer at support must produce an entry');
    assert.equal(entry.side, 'LONG');
});

test('filters, empty conditions and alert-only branches prevent trades', () => {
    const candles = makeCandles();
    const totalEntries = (result) => result.trades.length + (result.openPosition ? 1 : 0);
    const rsiCondition = { type: 'RSI', params: { period: 14, condition: '<', value: 60 } };

    const blockedByFilter = {
        bias: 'bullish',
        filters: [{ type: 'ADX', params: { period: 14, condition: '>', value: 1000 } }],
        ifBlocks: [{ type: 'if', conditions: [rsiCondition], actions: longActions() }],
        exitConditions: [],
    };
    assert.equal(totalEntries(simulate(blockedByFilter, candles)), 0, 'a false filter must block every entry');

    const emptyConditions = {
        bias: 'bullish',
        filters: [],
        ifBlocks: [{ type: 'if', conditions: [], actions: longActions() }],
        exitConditions: [],
    };
    assert.equal(totalEntries(simulate(emptyConditions, candles)), 0, 'an IF without conditions must fail closed');

    const alertOnly = {
        bias: 'bullish',
        filters: [],
        ifBlocks: [{ type: 'if', conditions: [rsiCondition], actions: [{ type: 'ALERT_ONLY', params: {} }] }],
        exitConditions: [],
    };
    assert.equal(totalEntries(simulate(alertOnly, candles)), 0, 'ALERT_ONLY must not open a trade');
});

test('a TradingView signal drives a strategy entry exactly once', () => {
    const candles = makeCandles();
    const strategy = {
        bias: 'bullish',
        filters: [],
        ifBlocks: [{
            type: 'if',
            conditions: [{
                type: 'TRADINGVIEW_SIGNAL',
                params: { signal: 'squeeze', direction: 'buy', maxAge: 10 },
            }],
            actions: [
                { type: 'ENTER_LONG', params: {} },
                { type: 'STOP_LOSS', params: { type: 'points', value: 1.5 } },
                { type: 'TAKE_PROFIT', params: { type: 'points', value: 3 } },
                { type: 'POSITION_SIZE', params: { type: 'pct_capital', value: 1 } },
            ],
        }],
        exitConditions: [],
    };

    const withSignal = simulate(strategy, candles, 160, 220);
    const taken = withSignal.trades[0] || withSignal.openPosition;
    assert.ok(taken, 'signal must open a position');
    assert.equal(taken.entryIndex, 220, 'entry must happen on the signal bar');
    assert.equal(taken.side, 'LONG');

    const withoutSignal = simulate(strategy, candles, 160, null);
    assert.equal(withoutSignal.trades.length + (withoutSignal.openPosition ? 1 : 0), 0, 'no signal means no trade');
});
