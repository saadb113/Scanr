'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { __test } = require('../strategyBot');
const {
    evaluateBlock, evaluateFilterBlocks, evaluateConditionBlocks,
    blockSummary, getNeededPeriods, resolveProtection,
} = __test;

function candlesFor(count, highFn, lowFn, closeFn = (i) => 100) {
    return Array.from({ length: count }, (_, i) => ({
        open: closeFn(i), high: highFn(i), low: lowFn(i), close: closeFn(i), volume: 100,
    }));
}

function baseInd() {
    return {
        price: 110,
        rsi: 25,
        prevRsi: 45,
        macd: { hist: 1, histPrev: -1 },
        emas: { 12: 100, 26: 90, 200: 80 },
        smas: {},
        bb: { upper: 105, mid: 100, lower: 95 },
        volumeRatio: 2.5,
        atr: 5,
        stoch: { k: 10, d: 15, prevK: 5, prevD: 20 },
        adx: { adx: 30, plusDI: 30, minusDI: 10 },
        supertrend: { direction: 'bullish', prevDirection: 'bearish', value: 100 },
        ichimoku: {
            tenkan: 110, kijun: 100, prevTenkan: 95, prevKijun: 100,
            senkouA: 105, senkouB: 102, cloudA: 103, cloudB: 101,
        },
        vwap: { value: 105, prev: 100 },
        stochRsi: { k: 10, d: 15, prevK: 5, prevD: 20 },
        cci: { value: 120, prev: 80 },
        williamsR: { value: -85, prev: -70 },
        mfi: { value: 85, prev: 75 },
        obv: { obv: 200, prevObv: 180, ema: 150, prevEma: 140 },
        psar: { trendUp: true, prevTrendUp: false },
        trend4h: 'bullish',
        trend1h: 'bullish',
        trendMtf: { '1h': 'bullish', '4h': 'bullish' },
        tradeDir: 'bullish',
        candles5m: [
            { open: 100, high: 101, low: 99, close: 100, volume: 100 },
            { open: 100, high: 111, low: 99, close: 110, volume: 100 },
        ],
    };
}

function check(name, block, ind, expected, message) {
    const result = evaluateBlock(block, { ...ind, _logMsgs: [] });
    assert.equal(result, expected, `${name}: ${message || ''}`);
    assert.doesNotThrow(() => blockSummary(block), `${name}: blockSummary crashed`);
}

test('every strategy condition evaluates true and false correctly', () => {
    const ind = baseInd();

    check('RSI', { type: 'RSI', params: { condition: '<', value: 30 } }, ind, true);
    check('RSI false', { type: 'RSI', params: { condition: '<', value: 20 } }, ind, false);
    check('RSI_CROSS', { type: 'RSI_CROSS', params: { level: 50, direction: 'cross_above' } }, { ...ind, prevRsi: 45, rsi: 55 }, true);
    check('RSI_CROSS false', { type: 'RSI_CROSS', params: { level: 50, direction: 'cross_above' } }, { ...ind, prevRsi: 55, rsi: 45 }, false);

    check('MACD_CROSS', { type: 'MACD_CROSS', params: { direction: 'bullish' } }, ind, true);
    check('MACD_CROSS false', { type: 'MACD_CROSS', params: { direction: 'bearish' } }, ind, false);
    check('MACD_HIST', { type: 'MACD_HIST', params: { condition: 'above' } }, ind, true);
    check('MACD_HIST false', { type: 'MACD_HIST', params: { condition: 'below' } }, { ...ind, macd: { hist: -1, histPrev: 1 } }, true);
    check('MACD_HIST above false', { type: 'MACD_HIST', params: { condition: 'above' } }, { ...ind, macd: { hist: -1, histPrev: 1 } }, false);

    check('EMA_CROSS', { type: 'EMA_CROSS', params: { fastPeriod: 12, slowPeriod: 26, direction: 'above', maType: 'EMA' } }, ind, true);
    check('EMA_CROSS false', { type: 'EMA_CROSS', params: { fastPeriod: 12, slowPeriod: 26, direction: 'below', maType: 'EMA' } }, ind, false);
    check('PRICE_EMA', { type: 'PRICE_EMA', params: { period: 26, direction: 'above', maType: 'EMA' } }, ind, true);
    check('PRICE_EMA false', { type: 'PRICE_EMA', params: { period: 26, direction: 'below', maType: 'EMA' } }, ind, false);

    check('BB above', { type: 'BB', params: { condition: 'above_upper', period: 20 } }, ind, true);
    check('BB below', { type: 'BB', params: { condition: 'below_lower', period: 20 } }, { ...ind, price: 90 }, true);
    check('BB false', { type: 'BB', params: { condition: 'above_upper', period: 20 } }, { ...ind, price: 100 }, false);

    check('VOLUME_SPIKE', { type: 'VOLUME_SPIKE', params: { multiplier: 2 } }, ind, true);
    check('VOLUME_SPIKE false', { type: 'VOLUME_SPIKE', params: { multiplier: 3 } }, ind, false);
    check('ATR', { type: 'ATR', params: { condition: '>', value: 4 } }, ind, true);
    check('ATR false', { type: 'ATR', params: { condition: '<', value: 4 } }, ind, false);

    check('STOCHASTIC', { type: 'STOCHASTIC', params: { condition: 'k_below', value: 20 } }, ind, true);
    check('STOCHASTIC false', { type: 'STOCHASTIC', params: { condition: 'k_above', value: 50 } }, ind, false);

    check('ADX', { type: 'ADX', params: { period: 14, condition: '>', value: 25 } }, ind, true);
    check('ADX false', { type: 'ADX', params: { period: 14, condition: '>', value: 40 } }, ind, false);
    check('DMI', { type: 'DMI', params: { direction: 'bullish' } }, ind, true);
    check('DMI false', { type: 'DMI', params: { direction: 'bearish' } }, ind, false);

    check('SUPERTREND', { type: 'SUPERTREND', params: { condition: 'bullish' } }, ind, true);
    check('SUPERTREND false', { type: 'SUPERTREND', params: { condition: 'bearish' } }, ind, false);
    check('SUPERTREND flip', { type: 'SUPERTREND', params: { condition: 'flip_bullish' } }, ind, true);
    check('SUPERTREND flip false', { type: 'SUPERTREND', params: { condition: 'flip_bearish' } }, ind, false);

    check('ICHIMOKU above cloud', { type: 'ICHIMOKU', params: { condition: 'above_cloud' } }, ind, true);
    check('ICHIMOKU below cloud', { type: 'ICHIMOKU', params: { condition: 'below_cloud' } }, { ...ind, price: 90 }, true);
    check('ICHIMOKU in cloud', { type: 'ICHIMOKU', params: { condition: 'in_cloud' } }, { ...ind, price: 102 }, true);
    check('ICHIMOKU false', { type: 'ICHIMOKU', params: { condition: 'above_cloud' } }, { ...ind, price: 90 }, false);
    check('ICHIMOKU TK cross', { type: 'ICHIMOKU', params: { condition: 'tk_cross_above' } }, ind, true);
    check('ICHIMOKU TK cross false', { type: 'ICHIMOKU', params: { condition: 'tk_cross_below' } }, ind, false);

    check('VWAP above', { type: 'VWAP', params: { condition: 'above' } }, ind, true);
    check('VWAP below', { type: 'VWAP', params: { condition: 'below' } }, { ...ind, price: 90 }, true);
    check('VWAP cross', { type: 'VWAP', params: { condition: 'cross_above' } }, ind, true);
    check('VWAP false', { type: 'VWAP', params: { condition: 'above' } }, { ...ind, price: 90 }, false);

    check('STOCH_RSI', { type: 'STOCH_RSI', params: { condition: 'k_below', value: 20 } }, ind, true);
    check('STOCH_RSI false', { type: 'STOCH_RSI', params: { condition: 'k_above', value: 50 } }, ind, false);

    check('CCI', { type: 'CCI', params: { condition: 'above', value: 100 } }, ind, true);
    check('CCI cross', { type: 'CCI', params: { condition: 'cross_above', value: 100 } }, ind, true);
    check('CCI false', { type: 'CCI', params: { condition: 'below', value: -100 } }, ind, false);

    check('WILLIAMS_R', { type: 'WILLIAMS_R', params: { condition: 'below', value: -80 } }, ind, true);
    check('WILLIAMS_R false', { type: 'WILLIAMS_R', params: { condition: 'above', value: -20 } }, ind, false);
    check('MFI', { type: 'MFI', params: { condition: 'above', value: 80 } }, ind, true);
    check('MFI false', { type: 'MFI', params: { condition: 'below', value: 20 } }, ind, false);

    check('OBV ema', { type: 'OBV', params: { condition: 'above_ema' } }, ind, true);
    check('OBV rising', { type: 'OBV', params: { condition: 'rising' } }, ind, true);
    check('OBV false', { type: 'OBV', params: { condition: 'below_ema' } }, ind, false);

    check('PSAR bullish', { type: 'PSAR', params: { condition: 'bullish' } }, ind, true);
    check('PSAR flip', { type: 'PSAR', params: { condition: 'flip_bullish' } }, ind, true);
    check('PSAR false', { type: 'PSAR', params: { condition: 'bearish' } }, ind, false);

    const hammer = candlesFor(3, () => 101.2, () => 97, (i) => (i === 2 ? 100 : 100));
    hammer[2] = { open: 100, high: 101.2, low: 97, close: 101, volume: 100 };
    check('CANDLE_PATTERN', { type: 'CANDLE_PATTERN', params: { pattern: 'hammer' } }, { ...ind, candles5m: hammer }, true);
    const notHammer = hammer.slice(0, 2).concat([{ open: 101, high: 105, low: 100.8, close: 101.1, volume: 100 }]);
    check('CANDLE_PATTERN false', { type: 'CANDLE_PATTERN', params: { pattern: 'hammer' } }, { ...ind, candles5m: notHammer }, false);

    const supportCandles = candlesFor(60, () => 105, () => 100, () => 100);
    check('NEAR_SUPPORT', { type: 'NEAR_SUPPORT', params: { pct: 1.5 } }, { ...ind, price: 100.5, candles5m: supportCandles }, true);
    check('NEAR_SUPPORT false', { type: 'NEAR_SUPPORT', params: { pct: 1.5 } }, { ...ind, price: 110, candles5m: supportCandles }, false);
    const resistanceCandles = candlesFor(60, () => 110, () => 100, () => 105);
    check('NEAR_RESISTANCE', { type: 'NEAR_RESISTANCE', params: { pct: 1.5 } }, { ...ind, price: 109.5, candles5m: resistanceCandles }, true);
    check('NEAR_RESISTANCE false', { type: 'NEAR_RESISTANCE', params: { pct: 1.5 } }, { ...ind, price: 100, candles5m: resistanceCandles }, false);

    const swingCandles = (high1, high2, low1 = 90, low2 = 90) => {
        const rows = candlesFor(60, () => 100, () => 90, () => 95);
        rows[42] = { ...rows[42], high: high1, low: low1 };
        rows[46] = { ...rows[46], high: high2, low: low2 };
        return rows;
    };
    const higherHighs = swingCandles(105, 110);
    check('HIGHER_HIGH', { type: 'HIGHER_HIGH', params: {} }, { ...ind, candles5m: higherHighs }, true);
    check('HIGHER_HIGH false', { type: 'HIGHER_HIGH', params: {} }, { ...ind, candles5m: swingCandles(110, 105) }, false);
    const swingLowCandles = (low1, low2) => {
        const rows = candlesFor(60, () => 105, () => 100, () => 102);
        rows[42] = { ...rows[42], low: low1 };
        rows[46] = { ...rows[46], low: low2 };
        return rows;
    };
    check('LOWER_LOW', { type: 'LOWER_LOW', params: {} }, { ...ind, candles5m: swingLowCandles(95, 90) }, true);
    check('LOWER_LOW false', { type: 'LOWER_LOW', params: {} }, { ...ind, candles5m: swingLowCandles(90, 95) }, false);

    check('TREND_4H', { type: 'TREND_4H', params: { direction: 'bullish' } }, ind, true);
    check('TREND_4H false', { type: 'TREND_4H', params: { direction: 'bearish' } }, ind, false);
    check('TREND_1H', { type: 'TREND_1H', params: { direction: 'bullish' } }, ind, true);
    check('TREND_1H false', { type: 'TREND_1H', params: { direction: 'bearish' } }, ind, false);
    check('TREND_MTF', { type: 'TREND_MTF', params: { timeframe: '4h', direction: 'bullish' } }, ind, true);
    check('TREND_MTF false', { type: 'TREND_MTF', params: { timeframe: '4h', direction: 'bearish' } }, ind, false);
    check('TREND_ALIGN', { type: 'TREND_ALIGN', params: { tfA: '1h', tfB: '4h', alignment: 'full' } }, ind, true);
    check('TREND_ALIGN false', { type: 'TREND_ALIGN', params: { tfA: '1h', tfB: '4h', alignment: 'full' } }, { ...ind, tradeDir: 'bearish' }, false);

    check('TRADING_HOURS all day', { type: 'TRADING_HOURS', params: { startHour: 0, endHour: 23 } }, ind, true);
    const pkt = new Date(Date.now() + 5 * 3600000);
    const offHour = (pkt.getUTCHours() + 2) % 24;
    check('TRADING_HOURS false', { type: 'TRADING_HOURS', params: { startHour: offHour, endHour: offHour } }, ind, false);

    const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    check('DAY_OF_WEEK all', { type: 'DAY_OF_WEEK', params: { days: 'Sun,Mon,Tue,Wed,Thu,Fri,Sat' } }, ind, true);
    const otherDay = dayNames[(pkt.getUTCDay() + 1) % 7];
    check('DAY_OF_WEEK false', { type: 'DAY_OF_WEEK', params: { days: otherDay } }, ind, false);

    // TradingView webhook signals must match name, direction, age and expiry.
    const now = Date.now();
    const tvSignal = (over = {}) => ({
        _id: 'sig1',
        action: 'buy',
        signal: 'squeeze',
        receivedAt: new Date(now - 60000),
        expiresAt: new Date(now + 5 * 60000),
        consumedAt: null,
        ...over,
    });
    const tvBlock = { type: 'TRADINGVIEW_SIGNAL', params: { signal: 'squeeze', direction: 'buy', maxAge: 10 } };
    const tvInd = (over = {}) => ({ ...ind, externalSignals: [tvSignal(over)] });
    check('TRADINGVIEW_SIGNAL buy', tvBlock, tvInd(), true);
    check('TRADINGVIEW_SIGNAL wrong direction', { ...tvBlock, params: { ...tvBlock.params, direction: 'sell' } }, tvInd(), false);
    check('TRADINGVIEW_SIGNAL name mismatch', { ...tvBlock, params: { ...tvBlock.params, signal: 'other' } }, tvInd(), false);
    check('TRADINGVIEW_SIGNAL any direction', { ...tvBlock, params: { ...tvBlock.params, direction: 'any' } }, tvInd(), true);
    check('TRADINGVIEW_SIGNAL expired', tvBlock, tvInd({ expiresAt: new Date(now - 1000) }), false);
    check('TRADINGVIEW_SIGNAL too old', { ...tvBlock, params: { ...tvBlock.params, maxAge: 1 } }, tvInd({ receivedAt: new Date(now - 2 * 60000) }), false);
    check('TRADINGVIEW_SIGNAL consumed', tvBlock, tvInd({ consumedAt: new Date(now - 1000) }), false);
    check('TRADINGVIEW_SIGNAL no signals', tvBlock, ind, false);

    const pendingInd = { ...ind, externalSignals: [tvSignal()], _logMsgs: [] };
    assert.equal(evaluateBlock(tvBlock, pendingInd), true);
    assert.equal(pendingInd._pendingSignal?._id, 'sig1', 'matching signal must be offered for consumption');

    // Unknown conditions must fail closed, never pass as true.
    check('unknown block fails closed', { type: 'NOT_A_REAL_BLOCK', params: {} }, ind, false);

    // Custom periods must reach the indicator calculator.
    const periods = getNeededPeriods([
        { type: 'ATR', params: { period: 7 } },
        { type: 'BB', params: { period: 50 } },
        { type: 'STOCHASTIC', params: { kPeriod: 21, dPeriod: 5 } },
        { type: 'EMA_CROSS', params: { maType: 'EMA', fastPeriod: 9, slowPeriod: 21 } },
    ]);
    assert.equal(periods.indicatorParams.atrPeriod, 7);
    assert.equal(periods.indicatorParams.bbPeriod, 50);
    assert.equal(periods.indicatorParams.stochKPeriod, 21);
    assert.equal(periods.indicatorParams.stochDPeriod, 5);
    assert.deepEqual(periods.emaPeriods, [9, 21]);

    const trueBlock  = { type: 'RSI', params: { condition: '<', value: 30 } };
    const falseBlock = { type: 'RSI', params: { condition: '<', value: 10 } };
    assert.equal(evaluateConditionBlocks([trueBlock, trueBlock], ind), true, 'AND conditions');
    assert.equal(evaluateConditionBlocks([trueBlock, falseBlock], ind), false, 'AND with false');
    assert.equal(evaluateConditionBlocks([trueBlock, { ...falseBlock, operator: 'OR' }], ind), true, 'OR with true');
    assert.equal(evaluateFilterBlocks([trueBlock, trueBlock], ind), true, 'all filters pass');
    assert.equal(evaluateFilterBlocks([trueBlock, falseBlock], ind), false, 'one filter fails');
});

test('SL/TP resolution uses TradingView levels only when requested', () => {
    const actions = (slType, slValue, tpType, tpValue) => [
        { type: 'STOP_LOSS', params: { type: slType, value: slValue } },
        { type: 'TAKE_PROFIT', params: { type: tpType, value: tpValue } },
    ];

    let r = resolveProtection('Buy', 100, 2, actions('points', 5, 'points', 10));
    assert.equal(r.sl, 95);
    assert.equal(r.tp, 110);

    r = resolveProtection('Buy', 100, 2, actions('signal', 1, 'signal', 1), { sl: 97, tp: 108 });
    assert.equal(r.sl, 97);
    assert.equal(r.tp, 108);

    r = resolveProtection('Sell', 100, 2, actions('signal', 1, 'signal', 1), { sl: 103, tp: 92 });
    assert.equal(r.sl, 103);
    assert.equal(r.tp, 92);

    // Alert levels on the wrong side are ignored; ATR keeps the stop protected
    // and the invalid signal TP is not used.
    r = resolveProtection('Buy', 100, 2, actions('signal', 1, 'signal', 1), { sl: 103, tp: 95 });
    assert.equal(r.sl, 98);
    assert.equal(r.tp, null);

    // A signal level can anchor an RR block.
    r = resolveProtection('Buy', 100, 2, actions('signal', 1, 'rr', 2), { sl: 97 });
    assert.equal(r.sl, 97);
    assert.equal(r.tp, 106);

    r = resolveProtection('Buy', 100, 2, actions('rr', 2, 'signal', 1), { tp: 110 });
    assert.equal(r.sl, 95);
    assert.equal(r.tp, 110);
});
