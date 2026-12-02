'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const ind = require('../utils/indicators');
const { __test } = require('../strategyBot');
const { evaluateFilterBlocks, evaluateConditionBlocks } = __test;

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
        emas: {
            12: ind.calcEMASeries(closes, 12).at(-1),
            26: ind.calcEMASeries(closes, 26).at(-1),
            200: ind.calcEMASeries(closes, 200).at(-1),
        },
        smas: { 50: ind.calcSMASeries(closes, 50).at(-1) },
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

function slTp(entry, side, actions, atr) {
    const slBlock = actions.find((b) => b.type === 'STOP_LOSS');
    const tpBlock = actions.find((b) => b.type === 'TAKE_PROFIT');
    let slDist = null, tpDist = null;
    if (slBlock) {
        slDist = slBlock.params.type === 'points'
            ? +slBlock.params.value
            : (tpBlock?.params.type === 'points' ? +tpBlock.params.value / +slBlock.params.value : atr);
    }
    if (tpBlock) {
        tpDist = tpBlock.params.type === 'points'
            ? +tpBlock.params.value
            : (slDist != null ? slDist * +tpBlock.params.value : atr * 2);
    }
    const long = side === 'LONG';
    return {
        sl: slDist != null ? (long ? entry - slDist : entry + slDist) : null,
        tp: tpDist != null ? (long ? entry + tpDist : entry - tpDist) : null,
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

            if (!reason && strategy.exitConditions?.length) {
                indicators.tradeDir = long ? 'bullish' : 'bearish';
                if (evaluateConditionBlocks(strategy.exitConditions, indicators)) {
                    exitPrice = candle.close;
                    reason = 'exit-rule';
                }
            }

            if (reason) {
                position.exitIndex = i;
                position.exitPrice = exitPrice;
                position.reason = reason;
                position.pnl = (exitPrice - position.entryPrice) * (long ? 1 : -1) * position.qty;
                trades.push(position);
                position = null;
            }
            continue;
        }

        if (!evaluateFilterBlocks(strategy.filters || [], indicators)) continue;

        for (const ifBlock of strategy.ifBlocks) {
            indicators._logMsgs = [];
            const conditionsMet = ifBlock.conditions.length === 0 || evaluateConditionBlocks(ifBlock.conditions, indicators);
            indicators._logMsgs = [];
            if (!conditionsMet) continue;

            const entry = ifBlock.actions.find((b) => ['ENTER_LONG', 'ENTER_SHORT'].includes(b.type));
            if (!entry) continue;
            const side = entry.type === 'ENTER_LONG' ? 'LONG' : 'SHORT';
            const { sl, tp } = slTp(candle.close, side, ifBlock.actions, indicators.atr);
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
            };
            break;
        }
    }

    return { trades, openPosition: position };
}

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
                actions: [
                    { type: 'ENTER_SHORT', params: {} },
                    { type: 'STOP_LOSS', params: { type: 'points', value: 1.5 } },
                    { type: 'TAKE_PROFIT', params: { type: 'points', value: 3 } },
                    { type: 'POSITION_SIZE', params: { type: 'pct_capital', value: 1 } },
                ],
            }],
            exitConditions: [],
        },
    };

    for (const [name, strategy] of Object.entries(strategies)) {
        const result = simulate(strategy, candles);
        assert.ok(result.trades.length > 0, `${name}: expected at least one trade`);

        for (const trade of result.trades) {
            assert.ok(trade.entryIndex >= 140, `${name}: entry before warm-up`);
            assert.ok(['tp', 'sl', 'exit-rule'].includes(trade.reason), `${name}: invalid exit reason`);
            assert.ok(Number.isFinite(trade.exitPrice), `${name}: exit price missing`);
            assert.ok(Number.isFinite(trade.pnl), `${name}: pnl missing`);
            const expectedPositive = trade.side === 'LONG' ? trade.exitPrice > trade.entryPrice : trade.exitPrice < trade.entryPrice;
            assert.equal(trade.pnl > 0, expectedPositive, `${name}: pnl direction does not match price movement`);
            assert.ok(trade.entryIndex < trade.exitIndex, `${name}: exit before entry`);
        }

        const first = result.trades[0];
        const entryInd = first.indicatorsAtEntry;
        if (name === 'rsiReversion') assert.ok(entryInd.rsi < 32, 'rsiReversion entry RSI');
        if (name === 'emaTrend') assert.ok(entryInd.emas[12] > entryInd.emas[26] && entryInd.adx.adx > 8, 'emaTrend entry filters');
        if (name === 'bollingerReversion') assert.ok(entryInd.price < entryInd.bb.lower, 'bollingerReversion entry band');
        if (name === 'supertrendVwap') {
            assert.equal(entryInd.supertrend.direction, 'bullish', 'supertrendVwap entry Supertrend');
            assert.ok(entryInd.price > entryInd.vwap.value, 'supertrendVwap entry VWAP');
        }
        if (name === 'shortTrend') assert.equal(first.side, 'SHORT', 'shortTrend side');
    }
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
