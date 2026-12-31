'use strict';

// Batch 5 STRAT regression tests. Expected values are hand-calculated or
// definitional (flat/short series must be null, never a tradable sentinel).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const ind = require('../utils/indicators');
const smc = require('../utils/smc');
const registry = require('../utils/blockRegistry');
const { __test } = require('../strategyBot');
const { evaluateBlock, normalizeTimeframe, isWithinTradingMinutes, zonedWeekday, getMtfTrend, getTrend, getEntryDirection } = __test;

const candle = (i, o, h, l, c, v = 100) => ({ time: i * 60000, open: o, high: h, low: l, close: c, volume: v });
const flat = Array.from({ length: 60 }, (_, i) => candle(i, 100, 100, 100, 100, 10));

function baseInd(overrides = {}) {
  return {
    symbol: 'BTCUSDT', price: 110, rsi: 55, prevRsi: 45,
    macd: { hist: 1, histPrev: -1 },
    emas: { 12: 100, 26: 90 }, emasPrev: { 12: 89, 26: 90 },
    smas: {}, smasPrev: {}, bb: { upper: 105, mid: 100, lower: 95 },
    volumeRatio: 2.5, atr: 5, atrByPeriod: { 14: 5 },
    stoch: { k: 10, d: 15, prevK: 5, prevD: 20 },
    adx: { adx: 30, plusDI: 30, minusDI: 10 },
    vwap: { value: 105, prev: 100 },
    stochRsi: { k: 10, d: 15, prevK: 5, prevD: 20 },
    cci: { value: 120, prev: 80 }, williamsR: { value: -85, prev: -70 },
    mfi: { value: 85, prev: 75 }, obv: { obv: 200, prevObv: 180, ema: 150 },
    psar: { trendUp: true, prevTrendUp: false },
    trendMtf: {}, tradeDir: 'bullish',
    candles5m: [candle(0, 100, 101, 99, 100), candle(1, 100, 111, 99, 110)],
    _logMsgs: [],
    ...overrides,
  };
}
const ev = (block, overrides) => evaluateBlock(block, baseInd(overrides));

test('STRAT-01/08/10: warmup and flat series are null, never sentinels', () => {
  assert.equal(ind.calcRSI([100, 101, 102], 14), null);
  assert.equal(ind.calcRSI(flat.map((c) => c.close), 14), null);
  assert.deepEqual(ind.calcStochastic(flat), { k: null, d: null, prevK: null, prevD: null });
  assert.equal(ind.calcCCI(flat).value, null);
  assert.equal(ind.calcWilliamsR(flat).value, null);
  assert.equal(ind.calcMFI(flat).value, null);
  assert.deepEqual(ind.calcADX(flat.slice(0, 10)), { adx: null, plusDI: null, minusDI: null });
  assert.equal(ind.calcPSAR(flat.slice(0, 2)).trendUp, null);
  assert.equal(ind.calcATR(flat.slice(0, 5), 14), null);
  assert.equal(ind.calcVolumeRatio(flat.slice(0, 5)), null);
  assert.equal(ind.calcVWAP(flat.slice(0, 5), 20).value, null);
  const macdShort = ind.calcMACD(Array.from({ length: 20 }, (_, i) => 100 + i));
  assert.equal(macdShort.hist, null);
  // Linear +1/bar: EMA12 lags 5.5, EMA26 lags 12.5, MACD = 7, hist = 0.
  const macdUp = ind.calcMACD(Array.from({ length: 80 }, (_, i) => 100 + i));
  assert.ok(Math.abs(macdUp.macd - 7) < 1e-9);
  assert.ok(Math.abs(macdUp.hist) < 1e-9);
});

test('STRAT-01: null indicator values never satisfy a condition', () => {
  assert.equal(ev({ type: 'RSI_CROSS', params: { level: 50, direction: 'cross_above' } }, { rsi: 55, prevRsi: null }), false);
  assert.equal(ev({ type: 'MACD_CROSS', params: { direction: 'bullish' } }, { macd: { hist: 1, histPrev: null } }), false);
  assert.equal(ev({ type: 'ADX', params: { period: 14, condition: '<', value: 25 } }, { adx: { adx: null, plusDI: null, minusDI: null } }), false);
  assert.equal(ev({ type: 'DMI', params: { period: 14, direction: 'bearish' } }, { adx: { adx: null, plusDI: null, minusDI: null } }), false);
  assert.equal(ev({ type: 'PSAR', params: { condition: 'bullish' } }, { psar: { trendUp: null, prevTrendUp: null } }), false);
  assert.equal(ev({ type: 'VOLUME_SPIKE', params: { multiplier: 2 } }, { volumeRatio: null }), false);
  assert.equal(ev({ type: 'CCI', params: { period: 20, condition: 'below', value: -100 } }, { cci: { value: null, prev: null } }), false);
});

test('STRAT-02: NEAR_SUPPORT anchors on prior candles, pct default 1.5', () => {
  // Prior low 100, evaluated candle makes a new low 90 closing at 90.5.
  // Anchoring on itself would trigger; prior structure must not.
  const candles = [
    ...Array.from({ length: 55 }, (_, i) => candle(i, 105, 106, 100, 105)),
    candle(55, 95, 96, 90, 90.5),
  ];
  assert.equal(ev({ type: 'NEAR_SUPPORT', params: {} }, { price: 90.5, candles5m: candles }), false);
  // Price within 1.5% above prior support 100 triggers with default pct.
  const near = [...candles.slice(0, 55), candle(55, 102, 103, 101, 101.4)];
  assert.equal(ev({ type: 'NEAR_SUPPORT', params: {} }, { price: 101.4, candles5m: near }), true);
  // Legacy tolerance param still honoured.
  assert.equal(ev({ type: 'NEAR_SUPPORT', params: { tolerance: 0.5 } }, { price: 101.4, candles5m: near }), false);
});

test('STRAT-07: EMA/PRICE cross mode is an event, state remains default', () => {
  const block = { type: 'EMA_CROSS', params: { maType: 'EMA', fastPeriod: 12, slowPeriod: 26, direction: 'above' } };
  assert.equal(ev(block), true); // state
  assert.equal(ev({ ...block, params: { ...block.params, mode: 'cross' } }), true); // prev 89<=90, now 100>90
  assert.equal(ev({ ...block, params: { ...block.params, mode: 'cross' } }, { emasPrev: { 12: 95, 26: 90 } }), false);
  const priceBlock = { type: 'PRICE_EMA', params: { maType: 'EMA', period: 12, direction: 'above', mode: 'cross' } };
  // prev close 100, prev EMA 101 (below), now price 110 > EMA 100: cross.
  assert.equal(ev(priceBlock, { emasPrev: { 12: 101 } }), true);
  assert.equal(ev(priceBlock, { emasPrev: { 12: 99 } }), false);
});

test('STRAT-09: Donchian close confirmation, ATR %, forex volume disabled', () => {
  const candles = [
    ...Array.from({ length: 20 }, (_, i) => candle(i, 100, 105, 95, 100)),
    candle(20, 104, 110, 103, 104), // wick above 105, close below
  ];
  assert.equal(ev({ type: 'DONCHIAN', params: { period: 20, condition: 'breakout_high' } }, { candles5m: candles, price: 104 }), true);
  assert.equal(ev({ type: 'DONCHIAN', params: { period: 20, condition: 'breakout_high', confirm: 'close' } }, { candles5m: candles, price: 104 }), false);
  // ATR 5 on price 110 = 4.545% > 4, but absolute 5 is not > 6.
  assert.equal(ev({ type: 'ATR', params: { period: 14, condition: '>', value: 4, mode: 'pct' } }), true);
  assert.equal(ev({ type: 'ATR', params: { period: 14, condition: '>', value: 6 } }), false);
  assert.equal(ev({ type: 'VOLUME_SPIKE', params: { multiplier: 2 } }, { symbol: 'EUR_USD' }), false);
  assert.equal(ev({ type: 'VOLUME', params: { multiplier: 2 } }), true);
  assert.equal(ev({ type: 'ATR_FILTER', params: { period: 14, condition: '>', value: 4 } }), true);
});

test('STRAT-10: session VWAP is cumulative from UTC day start', () => {
  const day = [
    { time: Date.UTC(2026, 0, 1, 23, 0), open: 10, high: 12, low: 9, close: 11, volume: 100 },
    { time: Date.UTC(2026, 0, 2, 1, 0), open: 20, high: 22, low: 19, close: 21, volume: 300 },
  ];
  // Only second candle counts: typical price (22+19+21)/3 = 20.666...
  assert.ok(Math.abs(ind.calcSessionVWAP(day).value - 62 / 3) < 1e-9);
});

test('STRAT-11: HH/LL are formation events; pinbar direction selectable', () => {
  // Swing highs: 120 at idx5, 130 at idx15; confirmation candle is idx17.
  const mk = (lastIdx) => Array.from({ length: lastIdx + 1 }, (_, i) => {
    let high = 100;
    if (i === 5) high = 120;
    if (i === 15) high = 130;
    return candle(i, 100, high, 99, 100);
  });
  assert.equal(ev({ type: 'HIGHER_HIGH', params: {} }, { candles5m: mk(17) }), true);
  assert.equal(ev({ type: 'HIGHER_HIGH', params: {} }, { candles5m: mk(20) }), false);
  const pin = [candle(0, 100, 101, 99, 100), candle(1, 100, 101, 99, 100), candle(2, 100, 101.4, 90, 101)];
  assert.equal(ev({ type: 'CANDLE_PATTERN', params: { pattern: 'pinbar', direction: 'bullish' } }, { candles5m: pin }), true);
  assert.equal(ev({ type: 'CANDLE_PATTERN', params: { pattern: 'pinbar', direction: 'bearish' } }, { candles5m: pin }), false);
});

test('STRAT-12/17: trend warmup, timeframe normalization, MTF fetch', async () => {
  assert.equal(normalizeTimeframe('1D'), '1d');
  assert.equal(normalizeTimeframe('1W'), '1w');
  assert.equal(getTrend(flat.slice(0, 40)), 'neutral');
  let seen = null;
  const fetcher = async (symbol, tf, limit) => {
    seen = { symbol, tf, limit };
    return Array.from({ length: limit }, (_, i) => candle(i, 100 + i, 101 + i, 99 + i, 100 + i));
  };
  const trend = await getMtfTrend('BTCUSDT', '1D', fetcher, `test-${Date.now()}`);
  assert.equal(seen.tf, '1d');
  assert.ok(seen.limit >= 200);
  assert.equal(trend, 'bullish');
});

test('STRAT-13: trading hours minute precision/end-exclusive, weekday timezone', () => {
  assert.equal(isWithinTradingMinutes(17 * 60 + 59, 8 * 60, 18 * 60), true);
  assert.equal(isWithinTradingMinutes(18 * 60, 8 * 60, 18 * 60), false);
  assert.equal(isWithinTradingMinutes(60, 22 * 60, 2 * 60), true); // overnight
  assert.equal(isWithinTradingMinutes(0, 8 * 60, 8 * 60), true); // start=end = 24h
  // 2026-01-02 20:00 UTC is Friday UTC, Saturday in Karachi (+5).
  assert.equal(zonedWeekday(Date.UTC(2026, 0, 2, 20, 0), 'UTC'), 5);
  assert.equal(zonedWeekday(Date.UTC(2026, 0, 2, 20, 0), 'Asia/Karachi'), 6);
  const bad = registry.validateBlocks({
    filters: [{ type: 'DAY_OF_WEEK', params: { days: 'Funday', timezone: 'Asia/Karachi' } }],
    ifBlocks: [{ type: 'if', conditions: [{ type: 'RSI', params: {} }], actions: [{ type: 'ENTER_POSITION', params: { direction: 'long', sizeValue: 2, slPnl: 10 } }] }],
    exitConditions: [],
  });
  assert.ok(bad.errors.some((e) => /DAY_OF_WEEK\.days/.test(e.message)));
});

test('STRAT-14: one entry per branch, sizing caps, invalid direction', () => {
  const entry = (params) => ({ type: 'ENTER_POSITION', params: { direction: 'long', sizeType: 'pct_capital', sizeValue: 2, leverage: 1, slPnl: 10, ...params } });
  const wrap = (actions) => ({
    filters: [], exitConditions: [],
    ifBlocks: [{ type: 'if', conditions: [{ type: 'RSI', params: {} }], actions }],
  });
  assert.ok(registry.validateBlocks(wrap([entry({}), entry({ direction: 'short' })])).errors
    .some((e) => /only one entry/.test(e.message)));
  assert.ok(registry.validateBlocks(wrap([entry({ sizeValue: 150 })])).errors
    .some((e) => /cannot exceed 100/.test(e.message)));
  assert.ok(registry.validateBlocks(wrap([entry({ sizeType: 'risk_pct', sizeValue: 25 })])).errors
    .some((e) => /cannot exceed 10/.test(e.message)));
  assert.ok(registry.validateBlocks(wrap([entry({ direction: 'sideways' })])).errors.length > 0);
  assert.equal(getEntryDirection({ type: 'ENTER_POSITION', params: { direction: 'sideways' } }), null);
  assert.equal(getEntryDirection({ type: 'ENTER_POSITION', params: { direction: 'short' } }), 'bearish');
});

test('STRAT-15: custom zone/missing references are save errors; runtime logs', () => {
  const blocks = {
    filters: [{ type: 'CUSTOM:65f1c2d3e4b5a6c7d8e9f001', params: { condition: '>', value: 0 } }],
    ifBlocks: [], exitConditions: [],
  };
  assert.ok(registry.validateCustomBlocks(blocks, new Map()).some((e) => /deleted or unknown/.test(e.message)));
  const zoneDef = { name: 'Zones', steps: [{ type: 'OUTPUT', params: { style: 'zone' } }] };
  assert.ok(registry.validateCustomBlocks(blocks, new Map([['65f1c2d3e4b5a6c7d8e9f001', zoneDef]]))
    .some((e) => /zone output/.test(e.message)));
  const lineDef = { name: 'Line', steps: [{ type: 'OUTPUT', params: { style: 'line' } }] };
  assert.equal(registry.validateCustomBlocks(blocks, new Map([['65f1c2d3e4b5a6c7d8e9f001', lineDef]])).length, 0);
  const indMissing = baseInd({ customIndicators: {} });
  assert.equal(evaluateBlock(blocks.filters[0], indMissing), false);
  assert.ok(indMissing._logMsgs.some((m) => /missing/.test(m)));
});

test('STRAT-16: SMC cache signature distinguishes same-timestamp markets', () => {
  const a = Array.from({ length: 40 }, (_, i) => candle(i, 100, 101, 99, 100));
  const b = Array.from({ length: 40 }, (_, i) => candle(i, 200, 201, 199, 200));
  assert.notEqual(smc.candlesSignature(a), smc.candlesSignature(b));
  for (const type of ['SMC_FVG_PRICE', 'SMC_FVG_MITIGATED', 'SMC_FVG_COUNT', 'SMC_PRICE_IN_OB',
    'SMC_OB_MITIGATED', 'SMC_OB_CONFIRMED', 'SMC_BOS', 'SMC_CHOCH', 'SMC_STRUCTURE_BIAS',
    'SMC_LIQUIDITY_SWEEP', 'SMC_PREMIUM_DISCOUNT']) {
    const r = smc.evaluateStrategyBlock({ type, params: {} }, a);
    assert.equal(typeof r.result, 'boolean', type);
    assert.ok(r.detail, type);
  }
  assert.equal(smc.evaluateStrategyBlock({ type: 'SMC_NOPE', params: {} }, a).result, false);
});

test('STRAT-19: unknown blocks fail visibly', () => {
  const snapshot = baseInd();
  assert.equal(evaluateBlock({ type: 'NOPE_BLOCK', params: {} }, snapshot), false);
  assert.ok(snapshot._logMsgs.some((m) => /Unknown block/.test(m)));
});

test('STRAT-18/20: registry, AI vocabulary and Pine support derive from BLOCK_DEFS', async () => {
  const cataloguePath = path.join(__dirname, '..', '..', 'frontend', 'src', 'utils', 'strategyBlocks.js');
  const { BLOCK_DEFS, PINE_UNSUPPORTED_BLOCKS, aiBlockSpec, aiBlockRules } = await import(pathToFileURL(cataloguePath).href);
  assert.deepEqual(Object.keys(registry.DEFS).sort(), Object.keys(BLOCK_DEFS).sort());
  for (const [type, def] of Object.entries(BLOCK_DEFS)) {
    const reg = registry.DEFS[type];
    assert.deepEqual(reg.zones, def.zones, type);
    assert.deepEqual(reg.defaults, def.defaults, type);
    assert.deepEqual(reg.params.map((p) => p.key), (def.params || []).map((p) => p.key), type);
    assert.equal(reg.pineSupported, !PINE_UNSUPPORTED_BLOCKS.includes(type), type);
  }
  const spec = aiBlockSpec();
  const rules = aiBlockRules();
  for (const type of Object.keys(BLOCK_DEFS)) {
    if (BLOCK_DEFS[type].category === 'LOGIC') continue;
    assert.ok(spec.includes(type), `AI spec missing ${type}`);
    assert.ok(rules[type], `AI rules missing ${type}`);
  }
  assert.ok(rules.BB.mult, 'BB mult must reach AI sanitiser');
  assert.ok(rules.MACD_CROSS.fastPeriod, 'MACD periods must reach AI sanitiser');
  assert.ok(spec.includes('CUSTOM:<id>'), 'AI spec must state custom blocks are unavailable');
  // Every condition block has an evaluator path (case label or SMC/custom).
  const botSource = fs.readFileSync(path.join(__dirname, '..', 'strategyBot.js'), 'utf8');
  for (const [type, def] of Object.entries(BLOCK_DEFS)) {
    if (!def.zones.includes('conditions') && !def.zones.includes('filters')) continue;
    if (type.startsWith('SMC_')) continue;
    assert.ok(botSource.includes(`case '${type}'`), `no evaluator case for ${type}`);
  }
  const aiSource = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'src', 'pages', 'StrategyAI.jsx'), 'utf8');
  assert.ok(aiSource.includes('aiBlockSpec()') && aiSource.includes('aiBlockRules()'));
  const builderSource = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'src', 'pages', 'Strategy.jsx'), 'utf8');
  assert.ok(builderSource.includes('UNSUPPORTED in Pine export'));
  assert.ok(!builderSource.includes('return `true // ${BLOCK_DEFS'));
});

test('STRAT-10/16/17 residuals: Ichimoku null cloud, SMC direction, MTF alias, Bybit 1w', () => {
  const forty = Array.from({ length: 40 }, (_, i) => candle(i, 100, 101, 99, 100));
  assert.equal(ind.calcIchimoku(forty).cloudA, null);
  assert.equal(smc.evaluateStrategyBlock({ type: 'SMC_BOS', params: { direction: 'sideways' } }, forty).result, false);
  assert.equal(typeof smc.evaluateStrategyBlock({ type: 'SMC_LIQUIDITY_SWEEP', params: { direction: 'both' } }, forty).result, 'boolean');
  assert.equal(ev({ type: 'TREND_MTF', params: { timeframe: '1D', direction: 'bullish' } }, { trendMtf: { '1d': 'bullish' } }), true);
  assert.equal(ev({ type: 'TREND_ALIGN', params: { tfA: '1D', tfB: '1W', alignment: 'full' } },
    { trendMtf: { '1d': 'bullish', '1w': 'bullish' }, tradeDir: 'bullish' }), true);
  const botSource = fs.readFileSync(path.join(__dirname, '..', 'strategyBot.js'), 'utf8');
  assert.ok(botSource.includes("'1w': 'W'"));
  assert.ok(!botSource.includes("|| '5'"));
});
