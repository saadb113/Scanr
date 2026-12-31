'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { __test } = require('../strategyBot');
const {
    evaluateBlock, evaluateFilterBlocks, evaluateConditionBlocks,
    blockSummary, getNeededPeriods, resolveProtection,
    findExitAction, findMatchingIfBranch, calculateQuantity, calculateEntryQuantity,
    getEntryBlock, getEntryDirection, getEntryLeverage, isWithinTradingHours, zonedHourMinute,
    getTrend, getStrategyTimeframes,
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
        supertrend: { direction: 'bullish', prevDirection: 'bearish', value: 100, hasPriorRealBar: true },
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
        rows[57] = { ...rows[57], high: high2, low: low2 }; // confirmed on last bar (formation event)
        return rows;
    };
    const higherHighs = swingCandles(105, 110);
    check('HIGHER_HIGH', { type: 'HIGHER_HIGH', params: {} }, { ...ind, candles5m: higherHighs }, true);
    check('HIGHER_HIGH false', { type: 'HIGHER_HIGH', params: {} }, { ...ind, candles5m: swingCandles(110, 105) }, false);
    const swingLowCandles = (low1, low2) => {
        const rows = candlesFor(60, () => 105, () => 100, () => 102);
        rows[42] = { ...rows[42], low: low1 };
        rows[57] = { ...rows[57], low: low2 }; // confirmed on last bar (formation event)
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
    check('TRADING_HOURS false', { type: 'TRADING_HOURS', params: { startHour: offHour, endHour: (offHour + 1) % 24 } }, ind, false);
    check('TRADING_HOURS start=end is 24h', { type: 'TRADING_HOURS', params: { startHour: offHour, endHour: offHour } }, ind, true);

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
        { type: 'RSI', params: { period: 21 } },
        { type: 'ATR', params: { period: 7 } },
        { type: 'BB', params: { period: 50 } },
        { type: 'STOCHASTIC', params: { kPeriod: 21, dPeriod: 5 } },
        { type: 'EMA_CROSS', params: { maType: 'EMA', fastPeriod: 9, slowPeriod: 21 } },
    ]);
    assert.equal(periods.indicatorParams.rsiPeriod, 21);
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

test('every condition variant evaluates correctly', () => {
    const ind = baseInd();

    // RSI comparison operators
    check('RSI <', { type: 'RSI', params: { condition: '<', value: 25 } }, ind, false);
    check('RSI <=', { type: 'RSI', params: { condition: '<=', value: 25 } }, ind, true);
    check('RSI >', { type: 'RSI', params: { condition: '>', value: 25 } }, ind, false);
    check('RSI >=', { type: 'RSI', params: { condition: '>=', value: 25 } }, ind, true);
    check('RSI =', { type: 'RSI', params: { condition: '=', value: 25 } }, ind, true);

    // SMA variants of the MA blocks
    const smaInd = { ...ind, emas: {}, smas: { 9: 110, 21: 100, 50: 105 } };
    check('MA_CROSS SMA above', { type: 'MA_CROSS', params: { maType: 'SMA', fastPeriod: 9, slowPeriod: 21, direction: 'above' } }, smaInd, true);
    check('EMA_CROSS SMA below', { type: 'EMA_CROSS', params: { maType: 'SMA', fastPeriod: 9, slowPeriod: 21, direction: 'below' } }, smaInd, false);
    check('PRICE_MA SMA above', { type: 'PRICE_MA', params: { maType: 'SMA', period: 50, direction: 'above' } }, { ...smaInd, price: 110 }, true);
    check('PRICE_MA invalid direction fails closed', { type: 'PRICE_MA', params: { maType: 'SMA', period: 50, direction: 'sideways' } }, smaInd, false);
    check('EMA_CROSS invalid direction fails closed', { type: 'EMA_CROSS', params: { fastPeriod: 9, slowPeriod: 21, direction: 'sideways' } }, smaInd, false);

    // MACD invalid variants fail closed
    check('MACD_CROSS invalid direction fails closed', { type: 'MACD_CROSS', params: { direction: 'sideways' } }, ind, false);
    check('MACD_HIST invalid condition fails closed', { type: 'MACD_HIST', params: { condition: 'sideways' } }, ind, false);

    // Stochastic variants
    const stochInd = (over = {}) => ({ ...ind, stoch: { k: 30, d: 20, prevK: 10, prevD: 15, ...over } });
    check('STOCH k_cross_above_d', { type: 'STOCHASTIC', params: { condition: 'k_cross_above_d' } }, stochInd(), true);
    check('STOCH k_cross_below_d', { type: 'STOCHASTIC', params: { condition: 'k_cross_below_d' } }, stochInd({ k: 10, d: 20, prevK: 30, prevD: 15 }), true);
    check('STOCH kd_both_below', { type: 'STOCHASTIC', params: { condition: 'kd_both_below', value: 35 } }, stochInd(), true);
    check('STOCH kd_both_above', { type: 'STOCHASTIC', params: { condition: 'kd_both_above', value: 15 } }, stochInd(), true);
    check('STOCH invalid condition fails closed', { type: 'STOCHASTIC', params: { condition: 'sideways' } }, stochInd(), false);

    // Stochastic RSI variants
    const stochRsiInd = (over = {}) => ({ ...ind, stochRsi: { k: 30, d: 20, prevK: 10, prevD: 15, ...over } });
    check('STOCH_RSI k_cross_above_d', { type: 'STOCH_RSI', params: { condition: 'k_cross_above_d' } }, stochRsiInd(), true);
    check('STOCH_RSI k_cross_below_d', { type: 'STOCH_RSI', params: { condition: 'k_cross_below_d' } }, stochRsiInd({ k: 10, d: 20, prevK: 30, prevD: 15 }), true);
    check('STOCH_RSI kd_both_below', { type: 'STOCH_RSI', params: { condition: 'kd_both_below', value: 35 } }, stochRsiInd(), true);
    check('STOCH_RSI kd_both_above', { type: 'STOCH_RSI', params: { condition: 'kd_both_above', value: 15 } }, stochRsiInd(), true);
    check('STOCH_RSI invalid condition fails closed', { type: 'STOCH_RSI', params: { condition: 'sideways' } }, stochRsiInd(), false);

    // VWAP cross below
    const vwapDown = {
        ...ind,
        price: 95,
        vwap: { value: 100, prev: 105 },
        candles5m: [
            { open: 100, high: 101, low: 99, close: 100, volume: 100 },
            { open: 105, high: 111, low: 104, close: 110, volume: 100 },
            { open: 95, high: 96, low: 94, close: 95, volume: 100 },
        ],
    };
    check('VWAP cross_below', { type: 'VWAP', params: { condition: 'cross_below' } }, vwapDown, true);
    check('VWAP invalid condition fails closed', { type: 'VWAP', params: { condition: 'sideways' } }, vwapDown, false);

    // CCI cross below
    check('CCI cross_below', { type: 'CCI', params: { condition: 'cross_below', value: 100 } }, { ...ind, cci: { value: 80, prev: 120 } }, true);
    check('CCI invalid condition fails closed', { type: 'CCI', params: { condition: 'sideways' } }, ind, false);

    // OBV falling + PSAR flip bearish
    check('OBV falling', { type: 'OBV', params: { condition: 'falling' } }, { ...ind, obv: { obv: 170, prevObv: 180, ema: 150, prevEma: 140 } }, true);
    check('PSAR flip bearish', { type: 'PSAR', params: { condition: 'flip_bearish' } }, { ...ind, psar: { trendUp: false, prevTrendUp: true } }, true);
    check('PSAR invalid condition fails closed', { type: 'PSAR', params: { condition: 'sideways' } }, ind, false);

    // Trend variants
    check('TREND_4H neutral', { type: 'TREND_4H', params: { direction: 'neutral' } }, { ...ind, trend4h: 'neutral' }, true);
    check('TREND_MTF any (neutral does not pass)', { type: 'TREND_MTF', params: { timeframe: '1h', direction: 'any' } }, { ...ind, trendMtf: { '1h': 'neutral', '4h': 'bullish' } }, false);
    check('TREND_MTF any (bullish passes)', { type: 'TREND_MTF', params: { timeframe: '4h', direction: 'any' } }, { ...ind, trendMtf: { '1h': 'neutral', '4h': 'bullish' } }, true);
    check('TREND_ALIGN partial', { type: 'TREND_ALIGN', params: { tfA: '1h', tfB: '4h', alignment: 'partial' } }, { ...ind, tradeDir: 'bullish', trendMtf: { '1h': 'bullish', '4h': 'bearish' } }, true);
    check('TREND_ALIGN full fails when split', { type: 'TREND_ALIGN', params: { tfA: '1h', tfB: '4h', alignment: 'full' } }, { ...ind, tradeDir: 'bullish', trendMtf: { '1h': 'bullish', '4h': 'bearish' } }, false);

    // DMI / Williams / MFI invalid variants fail closed
    check('DMI invalid direction fails closed', { type: 'DMI', params: { direction: 'sideways' } }, ind, false);
    check('WILLIAMS_R invalid condition fails closed', { type: 'WILLIAMS_R', params: { condition: 'sideways', value: -50 } }, ind, false);
    check('MFI invalid condition fails closed', { type: 'MFI', params: { condition: 'sideways', value: 50 } }, ind, false);

    // DAY_OF_WEEK accepts numeric arrays too
    const pktDay = new Date(Date.now() + 5 * 3600000).getUTCDay();
    check('DAY_OF_WEEK numeric true', { type: 'DAY_OF_WEEK', params: { days: [pktDay] } }, ind, true);
    check('DAY_OF_WEEK numeric false', { type: 'DAY_OF_WEEK', params: { days: [(pktDay + 1) % 7] } }, ind, false);

    // Multi-timeframe trend classification
    const trendCandles = (step) => Array.from({ length: 80 }, (_, i) => ({
        open: 100 + i * step, high: 101 + i * step, low: 99 + i * step,
        close: 100 + i * step, volume: 100,
    }));
    assert.equal(getTrend(trendCandles(1)), 'bullish');
    assert.equal(getTrend(trendCandles(-1)), 'bearish');
    assert.equal(getTrend(trendCandles(0)), 'neutral');
    assert.equal(getTrend(trendCandles(1).slice(0, 10)), 'neutral', 'short history is neutral');
});

test('multi-timeframe blocks use their own timeframe data', () => {
    const fast = { ...baseInd(), rsi: 20, prevRsi: 25, price: 100 };
    const slow = { ...baseInd(), rsi: 80, prevRsi: 75, price: 200 };
    const multi = {
        ...baseInd(),
        rsi: 50,
        price: 150,
        byTimeframe: { '1m': fast, '15m': slow },
    };

    check('1m RSI below', { type: 'RSI', params: { condition: '<', value: 30 }, timeframe: '1m' }, multi, true);
    check('15m RSI above', { type: 'RSI', params: { condition: '>', value: 70 }, timeframe: '15m' }, multi, true);
    check('15m RSI below is false', { type: 'RSI', params: { condition: '<', value: 30 }, timeframe: '15m' }, multi, false);
    check('missing timeframe falls back to primary', { type: 'RSI', params: { condition: '<', value: 30 }, timeframe: '4h' }, multi, false);
    check('no timeframe uses primary', { type: 'RSI', params: { condition: '>', value: 40 }, timeframe: '' }, multi, true);

    assert.equal(
        evaluateConditionBlocks([
            { type: 'RSI', params: { condition: '<', value: 30 }, timeframe: '1m' },
            { type: 'RSI', params: { condition: '>', value: 70 }, timeframe: '15m' },
        ], multi),
        true,
        'different timeframes can be combined in one strategy'
    );
});

test('nested IF chains use per-IF timeframes and fall back correctly', () => {
    const fast = { ...baseInd(), rsi: 20, prevRsi: 25, price: 100 };
    const slow = { ...baseInd(), rsi: 80, prevRsi: 75, price: 200 };
    const ind = {
        ...baseInd(),
        rsi: 50,
        price: 150,
        byTimeframe: { '1m': fast, '15m': slow },
    };

    const rsi = (timeframe, condition, value) => ({
        type: 'RSI', timeframe, params: { period: 14, condition, value },
    });
    const enterLong = { type: 'ENTER_LONG', params: {} };
    const enterShort = { type: 'ENTER_SHORT', params: {} };
    const exitPosition = { type: 'EXIT_POSITION', params: {} };

    const parent = {
        type: 'if',
        timeframe: '15m',
        conditions: [rsi('15m', '>', 70)],
        actions: [enterLong],
        children: [
            {
                type: 'if',
                timeframe: '1m',
                conditions: [rsi('1m', '<', 30)],
                actions: [],
                children: [{
                    type: 'if',
                    timeframe: '1m',
                    conditions: [rsi('1m', '<', 30)],
                    actions: [enterShort],
                }],
            },
            {
                type: 'elseif',
                timeframe: '1m',
                conditions: [rsi('1m', '>', 90)],
                actions: [exitPosition],
            },
            {
                type: 'else',
                conditions: [],
                actions: [exitPosition],
            },
        ],
    };

    let match = findMatchingIfBranch([parent], ind, { filters: [] });
    assert.ok(match, 'nested chain should match');
    assert.equal(match.depth, 3, 'deepest IF should win');
    assert.equal(match.ifBlock.actions[0].type, 'ENTER_SHORT');
    assert.deepEqual(
        match.path.map((block) => block.timeframe),
        ['15m', '1m', '1m'],
        'path keeps each IF timeframe'
    );

    // If the nested condition is false, the parent action is used.
    const fallback = {
        ...parent,
        children: [{
            type: 'if', timeframe: '1m',
            conditions: [rsi('1m', '>', 90)], actions: [exitPosition],
        }],
    };
    match = findMatchingIfBranch([fallback], ind, { filters: [] });
    assert.equal(match.depth, 1, 'parent branch should be used when child is false');
    assert.equal(match.ifBlock.actions[0].type, 'ENTER_LONG');

    // Nested ELSE IF works like the top-level chain.
    const elseIf = {
        type: 'if',
        timeframe: '15m',
        conditions: [rsi('15m', '>', 70)],
        actions: [],
        children: [
            {
                type: 'if', timeframe: '1m',
                conditions: [rsi('1m', '<', 10)], actions: [],
            },
            {
                type: 'elseif', timeframe: '1m',
                conditions: [rsi('1m', '<', 30)], actions: [enterLong],
            },
        ],
    };
    match = findMatchingIfBranch([elseIf], ind, { filters: [] });
    assert.equal(match.depth, 2);
    assert.equal(match.ifBlock.type, 'elseif');
    assert.equal(match.ifBlock.actions[0].type, 'ENTER_LONG');

    // AND/OR condition operators still apply inside a nested IF.
    const andOr = {
        type: 'if',
        timeframe: '1m',
        conditions: [
            rsi('1m', '<', 10),
            { ...rsi('1m', '<', 30), operator: 'OR' },
        ],
        actions: [enterLong],
    };
    match = findMatchingIfBranch([andOr], ind, { filters: [] });
    assert.ok(match, 'nested OR condition should match');

    // Depth is capped at three levels.
    const deep = {
        type: 'if', timeframe: '15m', conditions: [rsi('15m', '>', 70)], actions: [enterLong],
        children: [{
            type: 'if', timeframe: '1m', conditions: [rsi('1m', '<', 30)], actions: [enterLong],
            children: [{
                type: 'if', timeframe: '1m', conditions: [rsi('1m', '<', 30)], actions: [enterLong],
                children: [{
                    type: 'if', timeframe: '1m', conditions: [rsi('1m', '<', 30)], actions: [enterShort],
                }],
            }],
        }],
    };
    match = findMatchingIfBranch([deep], ind, { filters: [] });
    assert.equal(match.depth, 3, 'fourth level must not be evaluated');
});

test('nested IF indicators use the timeframe selected on each IF block', () => {
    const frames = {
        '15m': {
            ...baseInd(), price: 200, rsi: 80,
            cci: { value: 150, prev: 120 },
            stoch: { k: 80, d: 75, prevK: 70, prevD: 60 },
        },
        '1m': {
            ...baseInd(), price: 100, rsi: 20,
            cci: { value: -150, prev: -120 },
            stoch: { k: 10, d: 15, prevK: 5, prevD: 20 },
        },
        '5m': {
            ...baseInd(), price: 150, rsi: 50,
            cci: { value: -50, prev: -40 },
            stoch: { k: 25, d: 22, prevK: 20, prevD: 18 },
        },
    };
    const ind = { ...baseInd(), price: 175, byTimeframe: frames };
    const enterLong = { type: 'ENTER_LONG', params: {} };
    const enterShort = { type: 'ENTER_SHORT', params: {} };

    const strategy = {
        type: 'if',
        timeframe: '15m',
        conditions: [{ type: 'RSI', params: { condition: '>', value: 70 } }],
        actions: [enterLong],
        children: [{
            type: 'if',
            timeframe: '1m',
            conditions: [{ type: 'CCI', params: { condition: 'below', value: -100 } }],
            actions: [],
            children: [{
                type: 'if',
                timeframe: '5m',
                conditions: [{ type: 'STOCHASTIC', params: { condition: 'k_below', value: 30 } }],
                actions: [enterShort],
            }],
        }],
    };

    let match = findMatchingIfBranch([strategy], ind, { filters: [] });
    assert.equal(match.depth, 3);
    assert.equal(match.ifBlock.actions[0].type, 'ENTER_SHORT');
    assert.match(match.blockEvalStr, /^\[5m\]/, 'deepest branch reports its own timeframe');
    assert.match(match.blockEvalStr, /Stoch/i, 'deepest condition uses the 5m stochastic value');

    // The same 5m IF must fail when the 5m indicator is false, even if the
    // 1m and 15m indicators are still true.
    const falseFrame = {
        ...strategy,
        children: [{
            ...strategy.children[0],
            children: [{
                ...strategy.children[0].children[0],
                conditions: [{ type: 'STOCHASTIC', params: { condition: 'k_above', value: 80 } }],
            }],
        }],
    };
    match = findMatchingIfBranch([falseFrame], ind, { filters: [] });
    assert.equal(match.depth, 1, 'false 5m condition falls back to the parent');
    assert.equal(match.ifBlock.actions[0].type, 'ENTER_LONG');

    // IF timeframes drive the computed set; stale extra timeframes are ignored.
    assert.deepEqual(
        getStrategyTimeframes({
            timeframe: '5m',
            extraTimeframes: ['1h'],
            blocks: { ifBlocks: [strategy] },
        }),
        ['15m', '1m', '5m'],
        'active timeframes come from IF blocks'
    );
});

test('every candle pattern is detected and rejected correctly', () => {
    const mk = (open, high, low, close) => ({ open, high, low, close, volume: 100 });
    const patternInd = (c1, c2, c3) => ({
        ...baseInd(),
        candles5m: [mk(...c1), mk(...c2), mk(...c3)],
    });
    const filler = [100, 101, 99, 100];

    const cases = [
        ['hammer', [100, 101.2, 97, 101]],
        ['shooting_star', [101, 103, 99.8, 100]],
        ['doji', [100, 105, 95, 100.1]],
        ['bullish_engulfing', [99, 107, 98, 106], [105, 106, 99, 100]],
        ['bearish_engulfing', [106, 107, 98, 99], [100, 106, 99, 105]],
        ['morning_star', [99.5, 103.5, 99, 103], [99, 100, 98, 99.1], [105, 106, 99, 100]],
        ['evening_star', [105, 105.5, 100.5, 101], [105, 106, 104, 104.9], [100, 106, 99, 105]],
        ['pinbar', [100, 103, 99.9, 100.5]],
    ];

    for (const [pattern, c3, c2 = filler, c1 = filler] of cases) {
        check(`pattern ${pattern}`, { type: 'CANDLE_PATTERN', params: { pattern } }, patternInd(c1, c2, c3), true);
    }

    const neutral = patternInd(filler, filler, [100, 100.2, 99.8, 100.1]);
    check('pattern hammer false', { type: 'CANDLE_PATTERN', params: { pattern: 'hammer' } }, neutral, false);
    check('pattern doji false', { type: 'CANDLE_PATTERN', params: { pattern: 'doji' } }, neutral, false);
    check('pattern unknown fails closed', { type: 'CANDLE_PATTERN', params: { pattern: 'unicorn' } }, neutral, false);
});

test('exit actions, position sizing and trading hours are correct', () => {
    const ind = baseInd();
    const trueCond  = { type: 'RSI', params: { condition: '<', value: 30 } };
    const falseCond = { type: 'RSI', params: { condition: '<', value: 10 } };
    const exitAction = { type: 'EXIT_POSITION', params: {} };
    const enterAction = { type: 'ENTER_LONG', params: {} };

    const exitIf = { type: 'if', conditions: [trueCond], actions: [exitAction] };
    const falseIf = { type: 'if', conditions: [falseCond], actions: [exitAction] };
    const entryIf = { type: 'if', conditions: [trueCond], actions: [enterAction] };
    const elseExit = { type: 'else', conditions: [], actions: [exitAction] };

    assert.equal(findExitAction([exitIf], ind)?.block, exitIf, 'matching IF exit action');
    assert.equal(findExitAction([falseIf], ind), null, 'non-matching IF exit action');
    assert.equal(findExitAction([entryIf, elseExit], ind), null, 'ELSE must not run after a matched IF');
    assert.equal(findExitAction([{ ...entryIf, conditions: [falseCond] }, elseExit], ind)?.block, elseExit, 'ELSE runs after an unmatched IF');
    assert.equal(findExitAction([{ ...exitIf, conditions: [] }], ind), null, 'empty IF conditions fail closed');
    const elseifExit = { type: 'elseif', conditions: [trueCond], actions: [exitAction] };
    assert.equal(findExitAction([elseifExit], ind)?.block, elseifExit, 'ELSE IF exit action');

    // Position sizing
    assert.equal(calculateQuantity({ params: { type: 'fixed_usdt', value: 100 } }, 50), 2);
    assert.equal(calculateQuantity({ params: { type: 'pct_capital', value: 10 } }, 50, 1000), 2);
    assert.equal(calculateQuantity({ params: { type: 'pct_capital', value: 10 } }, 50), 0, 'BOT-31: missing balance never invents a size');
    assert.equal(calculateQuantity(null, 50), 0.01, 'default size');

    // Trading-hour windows, including overnight
    assert.equal(isWithinTradingHours(8, 8, 18), true);
    assert.equal(isWithinTradingHours(18, 8, 18), true);
    assert.equal(isWithinTradingHours(12, 8, 18), true);
    assert.equal(isWithinTradingHours(7, 8, 18), false);
    assert.equal(isWithinTradingHours(19, 8, 18), false);
    assert.equal(isWithinTradingHours(22, 22, 6), true);
    assert.equal(isWithinTradingHours(23, 22, 6), true);
    assert.equal(isWithinTradingHours(0, 22, 6), true);
    assert.equal(isWithinTradingHours(6, 22, 6), true);
    assert.equal(isWithinTradingHours(7, 22, 6), false);
    assert.equal(isWithinTradingHours(21, 22, 6), false);

    // Signal-level risk blocks summarize correctly
    assert.match(blockSummary({ type: 'STOP_LOSS', params: { type: 'signal', value: 1 } }), /TradingView/);
    assert.match(blockSummary({ type: 'TAKE_PROFIT', params: { type: 'signal' } }), /TradingView/);
    assert.match(blockSummary({ type: 'STOP_LOSS', params: { type: 'points', value: 5 } }), /5 pts/);
});

test('trading hours use the selected timezone', () => {
    const utcMidnight = Date.UTC(2026, 0, 1, 0, 30);
    const utc = zonedHourMinute(utcMidnight, 'UTC');
    assert.equal(utc.hour, 0);
    const pkt = zonedHourMinute(utcMidnight, 'Asia/Karachi');
    assert.equal(pkt.hour, 5);

    const block = { type: 'TRADING_HOURS', params: { timezone: 'UTC', startHour: 0, endHour: 1 } };
    const ind = { ...baseInd(), now: utcMidnight };
    assert.equal(evaluateBlock(block, ind), true);

    const pktBlock = { ...block, params: { ...block.params, timezone: 'Asia/Karachi' } };
    assert.equal(evaluateBlock(pktBlock, ind), false);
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

test('Enter Position sizes with margin × leverage and resolves PnL SL/TP', () => {
    const block = {
        type: 'ENTER_POSITION',
        params: {
            direction: 'long', sizeType: 'pct_capital', sizeValue: 10, leverage: 10, slPnl: 50, tpPnl: 100,
        },
    };

    assert.equal(getEntryBlock([block]), block);
    assert.equal(getEntryDirection(block), 'bullish');
    assert.equal(getEntryLeverage(block), 10);

    // 10% of 1,000 = 100 margin, 10x = 1,000 notional, price 50 => 20 qty.
    assert.equal(calculateEntryQuantity(block, 50, 1000), 20);

    const fixed = {
        ...block,
        params: { ...block.params, sizeType: 'fixed_usdt', sizeValue: 100, leverage: 5 },
    };
    assert.equal(calculateEntryQuantity(fixed, 50, 1000), 10); // 500 notional

    const short = { ...block, params: { ...block.params, direction: 'short' } };
    assert.equal(getEntryDirection(short), 'bearish');

    // 50 USDT SL / 2 qty = 25 price distance; 100 USDT TP = 50 distance.
    const long = resolveProtection('Buy', 100, 2, [block], null, 2);
    assert.equal(long.sl, 75);
    assert.equal(long.tp, 150);

    const sell = resolveProtection('Sell', 100, 2, [block], null, 2);
    assert.equal(sell.sl, 125);
    assert.equal(sell.tp, 50);

    const none = resolveProtection('Buy', 100, 2, [{
        ...block,
        params: { ...block.params, slPnl: 0, tpPnl: 0 },
    }], null, 2);
    assert.equal(none.sl, null);
    assert.equal(none.tp, null);

    assert.match(blockSummary(block), /ENTER LONG/);
    assert.match(blockSummary(block), /10×/);
    assert.match(blockSummary(block), /SL \$50/);
});

test('Enter Position: risk % sizing from percent or ATR stop distance', () => {
    // Risk 1% of 10,000 = 100 USDT at risk. 2% stop on a 100 price = 2 USDT
    // distance => 50 qty (5,000 notional, inside 10x leverage cap).
    const riskPct = {
        type: 'ENTER_POSITION',
        params: { direction: 'long', sizeType: 'risk_pct', sizeValue: 1, leverage: 10, stopMode: 'percent', slPct: 2, tpMode: 'rr', tpRr: 2 },
    };
    assert.equal(calculateEntryQuantity(riskPct, 100, 10000), 50);

    // ATR stop: 2 ATR of 1.5 = 3 distance => 100 / 3 qty.
    const riskAtr = {
        ...riskPct,
        params: { ...riskPct.params, stopMode: 'atr', atrMult: 2 },
    };
    assert.equal(calculateEntryQuantity(riskAtr, 100, 10000, 1.5), parseFloat((100 / 3).toFixed(8)));

    // Leverage caps the notional: 5% risk / 0.5% stop = 10x notional, with 2x leverage
    // the position is capped at 2 x 10,000 = 20,000 => 200 qty at price 100.
    const capped = {
        ...riskPct,
        params: { ...riskPct.params, sizeValue: 5, leverage: 2, slPct: 0.5 },
    };
    assert.equal(calculateEntryQuantity(capped, 100, 10000), 200);

    // No balance / no ATR produces no trade rather than a silent default size.
    assert.equal(calculateEntryQuantity(riskPct, 100, 0), 0);
    assert.equal(calculateEntryQuantity(riskAtr, 100, 10000, 0), 0);
});

test('Enter Position: percent stop, RR take-profit and ATR take-profit', () => {
    const base = {
        type: 'ENTER_POSITION',
        params: {
            direction: 'long', sizeType: 'fixed_usdt', sizeValue: 100, leverage: 5,
            stopMode: 'percent', slPct: 2, tpMode: 'rr', tpRr: 2,
        },
    };
    const long = resolveProtection('Buy', 100, 2, [base], null, 5);
    assert.equal(long.sl, 98);
    assert.equal(long.tp, 104);

    const sell = resolveProtection('Sell', 100, 2, [base], null, 5);
    assert.equal(sell.sl, 102);
    assert.equal(sell.tp, 96);

    const atrTp = resolveProtection('Buy', 100, 2, [{
        ...base,
        params: { ...base.params, stopMode: 'atr', atrMult: 2, tpMode: 'atr', tpAtrMult: 3 },
    }], null, 5);
    assert.equal(atrTp.sl, 96); // 2 ATR * 2
    assert.equal(atrTp.tp, 106); // 3 ATR * 2

    // RR with an ATR stop: TP distance = ATR multiple * RR.
    const atrRr = resolveProtection('Buy', 100, 2, [{
        ...base,
        params: { ...base.params, stopMode: 'atr', atrMult: 1.5, tpMode: 'rr', tpRr: 3 },
    }], null, 5);
    assert.equal(atrRr.sl, 97);
    assert.equal(atrRr.tp, 109);

    // Risk % sizing with default (pnl) stop mode falls back to slPct for the stop distance.
    const riskDefault = resolveProtection('Buy', 100, 2, [{
        ...base,
        params: { ...base.params, sizeType: 'risk_pct', sizeValue: 1, stopMode: 'pnl', slPct: 1.5, tpMode: 'rr', tpRr: 2 },
    }], null, 10);
    assert.equal(riskDefault.sl, 98.5);
    assert.equal(riskDefault.tp, 103);

    // 0 ATR leaves an ATR stop unset rather than producing NaN levels.
    const noAtr = resolveProtection('Buy', 100, 0, [{
        ...base,
        params: { ...base.params, stopMode: 'atr', tpMode: 'atr' },
    }], null, 5);
    assert.equal(noAtr.sl, null);
    assert.equal(noAtr.tp, null);

    // blockSummary reflects the advanced modes.
    const summary = blockSummary({
        type: 'ENTER_POSITION',
        params: { direction: 'short', sizeType: 'risk_pct', sizeValue: 1, leverage: 3, stopMode: 'percent', slPct: 1.5, tpMode: 'rr', tpRr: 2.5, timeExitBars: 12 },
    });
    assert.match(summary, /ENTER SHORT/);
    assert.match(summary, /Risk 1%/);
    assert.match(summary, /3×/);
    assert.match(summary, /SL 1\.5%/);
    assert.match(summary, /TP 2\.5R/);
    assert.match(summary, /exit after 12 bars/);
});
