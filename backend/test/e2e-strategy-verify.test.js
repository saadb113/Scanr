'use strict';

// Regression tests for the post-Tier-1 verification fixes (strategy
// C1-C8 + strategy Pine C3/C4). Adapted from /tmp/verify-strategy probes;
// deterministic and offline. Pine is exercised by extracting the generator
// from the frontend source (it is frontend-only code).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { __test: bot } = require('../strategyBot');
const bt = require('../strategyBacktest');
const { validateBlocks } = require('../utils/blockRegistry');
const { pineEmbed } = require('../utils/customIndicators');

// ── Pine extraction ──────────────────────────────────────────────────────
function loadPine() {
    const root = path.join(__dirname, '..', '..');
    const blocksSrc = fs.readFileSync(path.join(root, 'frontend/src/utils/strategyBlocks.js'), 'utf8')
        .replace(/^export const /gm, 'const ')
        .replace(/^export function /gm, 'function ');
    const src = fs.readFileSync(path.join(root, 'frontend/src/pages/Strategy.jsx'), 'utf8');
    const reg = src.slice(src.indexOf('const CUSTOM_BLOCK_PREFIX'), src.indexOf('const LIB_CATEGORIES'));
    const gen = src.slice(src.indexOf('function pineOp'), src.indexOf('\nexport default function Strategy()'));
    const code = `${blocksSrc}\n${reg}\n${gen}\nmodule.exports = { BLOCK_DEFS, PINE_UNSUPPORTED_BLOCKS, blockToPine, condsToPine, generatePineScript, registerCustomIndicatorBlocks, customIndicatorMeta };`;
    const mod = { exports: {} };
    // eslint-disable-next-line no-new-func
    new Function('module', 'exports', code)(mod, mod.exports);
    return mod.exports;
}
const pine = loadPine();
const ENTER_DEFAULTS = { ...pine.BLOCK_DEFS.ENTER_POSITION.defaults };
function pineCanvas(conditions, actions, extra = {}) {
    return {
        filters: extra.filters || [],
        exitConditions: extra.exitConditions || [],
        ifBlocks: [{
            id: 'if1', type: 'if', timeframe: extra.branchTf ?? null,
            conditions, actions, children: extra.children || [],
        }, ...(extra.moreBranches || [])],
    };
}
const EMA_COND = [{ id: 'c1', type: 'EMA_CROSS', params: { maType: 'EMA', fastPeriod: 5, slowPeriod: 20, direction: 'above', mode: 'cross' } }];
const enter = (params) => [{ id: 'a1', type: 'ENTER_POSITION', params: { ...ENTER_DEFAULTS, ...params } }];

// ── C1: per-block timeframes ─────────────────────────────────────────────
test('C1 getStrategyTimeframes collects branch, filter, exit and block timeframes', () => {
    const strategy = {
        timeframe: '5m',
        blocks: {
            filters: [{ id: 'f1', type: 'RSI', timeframe: '1h', params: { period: 14, condition: '>', value: 70 } }],
            exitConditions: [{ id: 'x1', type: 'RSI', timeframe: '4h', params: { period: 14, condition: '<', value: 30 } }],
            ifBlocks: [{
                id: 'if1', type: 'if', timeframe: '15m',
                conditions: [{ id: 'c1', type: 'RSI', timeframe: '30m', params: { period: 14, condition: '<', value: 30 } }],
                actions: enter({}),
                children: [{
                    id: 'if2', type: 'if', timeframe: '2h',
                    conditions: [{ id: 'c2', type: 'RSI', timeframe: '1d', params: { period: 14, condition: '<', value: 30 } }],
                    actions: enter({}), children: [],
                }],
            }],
        },
    };
    const tfs = bot.getStrategyTimeframes(strategy);
    for (const tf of ['15m', '1h', '4h', '30m', '2h', '1d', '5m']) {
        assert.ok(tfs.includes(tf), `missing ${tf} in ${tfs.join(',')}`);
    }
});

test('C1 block on an unfetched timeframe fails closed instead of using primary', () => {
    const block = { id: 'f1', type: 'RSI', timeframe: '1h', params: { period: 14, condition: '>', value: 70 } };
    // Primary snapshot would pass (rsi 80 > 70) but the 1h frame is missing.
    const ind = { rsi: 80, byTimeframe: { '5m': { rsi: 80 } }, _logMsgs: [] };
    assert.equal(bot.evaluateBlock(block, ind), false);
    assert.match(ind._logMsgs.join('\n'), /timeframe 1h was not fetched/);
    // When the frame is present it is the one evaluated.
    const ind2 = { rsi: 80, byTimeframe: { '1h': { rsi: 60 } }, _logMsgs: [] };
    assert.equal(bot.evaluateBlock(block, ind2), false);
    const ind3 = { rsi: 10, byTimeframe: { '1h': { rsi: 75 } }, _logMsgs: [] };
    assert.equal(bot.evaluateBlock(block, ind3), true);
});

test('C1 save validation rejects >8 distinct timeframes and bad custom block timeframe', () => {
    const tfs = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '1d'];
    const blocks = {
        filters: tfs.map((tf, i) => ({ id: `f${i}`, type: 'RSI', timeframe: tf, params: { period: 14, condition: '>', value: 70 } })),
        ifBlocks: [{ id: 'if1', type: 'if', timeframe: '15m', conditions: EMA_COND, actions: enter({}), children: [] }],
        exitConditions: [],
    };
    const result = validateBlocks(blocks);
    assert.ok(result.errors.some((e) => /distinct branch\/block timeframes/.test(e.message)), JSON.stringify(result.errors));

    const badCustom = {
        filters: [{ id: 'f1', type: 'CUSTOM:abc123', timeframe: '7m', params: { condition: '>', value: 0 } }],
        ifBlocks: [{ id: 'if1', type: 'if', timeframe: '15m', conditions: EMA_COND, actions: enter({}), children: [] }],
        exitConditions: [],
    };
    const result2 = validateBlocks(badCustom);
    assert.ok(result2.errors.some((e) => /timeframe/i.test(e.message)), JSON.stringify(result2.errors));
});

// ── C2: one TREND_MTF / TREND_ALIGN definition ───────────────────────────
function disagreementCloses() {
    // Price still above EMA50 (MTF bullish) while EMA12 < EMA26 (legacy
    // TREND_1H/4H bearish): the exact live/backtest disagreement from the
    // verification report.
    const closes = [];
    let p = 100;
    for (let i = 0; i < 120; i += 1) { p *= 1.01; closes.push(p); }
    for (let i = 0; i < 30; i += 1) { p *= 0.997; closes.push(p); }
    return closes;
}

test('C2 mtfTrendFromCloses is price-vs-EMA50 with band and 100-bar warmup', () => {
    const closes = disagreementCloses();
    assert.equal(bot.mtfTrendFromCloses(closes), 'bullish');
    assert.equal(bot.mtfTrendFromCloses(closes.slice(0, 50)), 'neutral');
    assert.equal(bot.mtfTrendFromCloses(Array(150).fill(100)), 'neutral');
});

test('C2 backtest trend series matches live definition; legacy stays EMA12/26', () => {
    const closes = disagreementCloses();
    const candles = closes.map((c, i) => ({ time: i * 3600000, open: c, high: c, low: c, close: c, volume: 1 }));
    assert.equal(bt.buildTrendSeries(candles).at(-1), 'bullish');
    assert.equal(bt.buildLegacyTrendSeries(candles).at(-1), 'bearish');
});

test('C2 TREND_ALIGN is direction-aware', () => {
    const block = { id: 'c1', type: 'TREND_ALIGN', params: { tfA: '1h', tfB: '4h', alignment: 'full' } };
    const bearish = { trendMtf: { '1h': 'bearish', '4h': 'bearish' }, tradeDir: 'bearish', _logMsgs: [] };
    const bullish = { trendMtf: { '1h': 'bearish', '4h': 'bearish' }, tradeDir: 'bullish', _logMsgs: [] };
    assert.equal(bot.evaluateBlock(block, bearish), true);
    assert.equal(bot.evaluateBlock(block, bullish), false);
});

// ── C5: warmup / snapshot parity ─────────────────────────────────────────
test('C5 warmup and snapshot window cover long-period blocks', () => {
    assert.ok(bt.warmupBarsFor([{ type: 'VWAP', params: { period: 500 } }]) >= 560);
    assert.ok(bt.snapshotWindowFor([{ type: 'VWAP', params: { period: 500 } }]) >= 500);
    assert.equal(bt.snapshotWindowFor([{ type: 'SMC_BOS', params: {} }]), 1199);
    assert.equal(bt.snapshotWindowFor([{ type: 'RSI', params: { period: 14 } }]), 400);
});

// ── Backtest harness ─────────────────────────────────────────────────────
function makePrepared({ candles, conditions, actions, startIndex = 60 }) {
    const tf = '15m';
    const primary = { tf, ms: bt.TF_MS[tf], candles, snapshots: new Map() };
    return {
        primaryTf: tf,
        primaryMs: bt.TF_MS[tf],
        primary,
        data: new Map([[tf, primary]]),
        signalTimeframes: [tf],
        filters: [],
        ifBlocks: [{
            id: 'if1', type: 'if', timeframe: tf, conditions, actions, children: [],
        }],
        exitConditions: [],
        trendSeries: {},
        startIndex,
        emaPeriods: [5, 20],
        smaPeriods: [],
        indicatorParams: {},
        warnings: [],
        candleCount: candles.length - startIndex,
    };
}
const baseStrategy = { maxTradesPerDay: 1000, dailyDrawdownLimit: 0, tradingHoursFrom: '', tradingHoursTo: '' };
const baseConfig = {
    startBalance: 10000, riskPct: 1, feeRate: 0, slippageRate: 0,
    maxTradesPerDay: 1000, dailyDrawdownLimit: 0,
};
const ALWAYS = [{ id: 'c1', type: 'VOLUME_SPIKE', params: { multiplier: 0 } }];

function seriesCandles(closes) {
    return closes.map((close, i) => {
        const open = i === 0 ? close : closes[i - 1];
        return {
            time: i * bt.TF_MS['15m'], open,
            high: Math.max(open, close) * 1.001,
            low: Math.min(open, close) * 0.999,
            close, volume: 1000,
        };
    });
}

// ── C6: liquidation model ────────────────────────────────────────────────
test('C6 leveraged loss is capped at margin via liquidation', async () => {
    const closes = [];
    let p = 100;
    for (let i = 0; i < 80; i += 1) { closes.push(p); p *= 1.0005; }
    for (let i = 0; i < 40; i += 1) { p *= 0.99; closes.push(p); } // ~-33%
    const prepared = makePrepared({
        candles: seriesCandles(closes),
        conditions: ALWAYS,
        actions: enter({
            direction: 'long', sizeType: 'pct_capital', sizeValue: 100, leverage: 10,
            stopMode: 'pnl', slPnl: 0, tpMode: 'pnl', tpPnl: 0, allowNoStop: true,
        }),
    });
    const result = await bt.simulate(prepared, baseStrategy, baseConfig);
    assert.ok(result.stats.liquidations >= 1, JSON.stringify(result.stats));
    assert.ok(result.trades.some((t) => t.closeReason === 'liquidation'));
    for (const trade of result.trades) {
        assert.ok(trade.pnl >= -10000 - 1e-6, `pnl ${trade.pnl} exceeds margin`);
    }
    assert.ok(result.stats.endBalance >= 0, `endBalance ${result.stats.endBalance}`);
    assert.ok(result.warnings.some((w) => /liquidation/i.test(w)), result.warnings.join(' | '));
});

// ── C7: guards ───────────────────────────────────────────────────────────
test('C7 maxDrawdownLimit stops the backtest run', async () => {
    const closes = [];
    let p = 200;
    for (let i = 0; i < 400; i += 1) { closes.push(p); p *= 0.998; }
    const actions = enter({
        direction: 'long', sizeType: 'pct_capital', sizeValue: 50, leverage: 1,
        stopMode: 'percent', slPct: 1, tpMode: 'rr', tpRr: 2,
    });
    const unlimited = await bt.simulate(
        makePrepared({ candles: seriesCandles(closes), conditions: ALWAYS, actions }),
        baseStrategy, baseConfig,
    );
    const limited = await bt.simulate(
        makePrepared({ candles: seriesCandles(closes), conditions: ALWAYS, actions }),
        { ...baseStrategy, maxDrawdownLimit: 150 },
        { ...baseConfig, maxDrawdownLimit: 150 },
    );
    assert.equal(limited.stoppedReason, 'max-drawdown');
    assert.ok(limited.warnings.some((w) => /drawdown/i.test(w)));
    assert.ok(limited.stats.totalTrades < unlimited.stats.totalTrades,
        `${limited.stats.totalTrades} !< ${unlimited.stats.totalTrades}`);
});

test('C7 daily drawdown stops the run instead of resuming next day', async () => {
    const closes = [];
    let p = 200;
    for (let i = 0; i < 600; i += 1) { closes.push(p); p *= 0.998; }
    const actions = enter({
        direction: 'long', sizeType: 'pct_capital', sizeValue: 50, leverage: 1,
        stopMode: 'percent', slPct: 1, tpMode: 'rr', tpRr: 2,
    });
    const result = await bt.simulate(
        makePrepared({ candles: seriesCandles(closes), conditions: ALWAYS, actions }),
        { ...baseStrategy, dailyDrawdownLimit: 100 },
        { ...baseConfig, dailyDrawdownLimit: 100 },
    );
    assert.equal(result.stoppedReason, 'daily-drawdown');
});

test('C7 legacy trading hours are enforced live with end-exclusive PKT semantics', () => {
    const strategy = { tradingHoursFrom: '8', tradingHoursTo: '18' };
    // PKT = UTC+5. 03:00 UTC = 08:00 PKT (inclusive start).
    assert.equal(bot.legacyTradingHoursAllows(strategy, Date.UTC(2026, 0, 5, 3, 0)), true);
    // 13:00 UTC = 18:00 PKT (exclusive end).
    assert.equal(bot.legacyTradingHoursAllows(strategy, Date.UTC(2026, 0, 5, 13, 0)), false);
    assert.equal(bot.legacyTradingHoursAllows(strategy, Date.UTC(2026, 0, 5, 2, 59)), false);
    assert.equal(bot.legacyTradingHoursAllows({}, Date.UTC(2026, 0, 5, 2, 59)), true);
});

// ── C8: ATR unavailable ──────────────────────────────────────────────────
test('C8 ATR stop with no ATR skips the entry with a warning, never unprotected', async () => {
    // Perfectly flat market: ATR is 0/unavailable.
    const closes = Array(200).fill(100);
    const prepared = makePrepared({
        candles: closes.map((close, i) => ({
            time: i * bt.TF_MS['15m'], open: close, high: close, low: close, close, volume: 1000,
        })),
        conditions: ALWAYS,
        actions: enter({
            direction: 'long', sizeType: 'pct_capital', sizeValue: 10, leverage: 1,
            stopMode: 'atr', atrPeriod: 14, atrMult: 2, tpMode: 'rr', tpRr: 2,
        }),
    });
    const result = await bt.simulate(prepared, baseStrategy, baseConfig);
    assert.equal(result.stats.totalTrades, 0);
    assert.ok(result.warnings.some((w) => /entry was skipped/i.test(w)), result.warnings.join(' | '));
});

// ── Pine C3: ENTER_POSITION modes ────────────────────────────────────────
test('Pine percent stop + RR target never emits stale $50/$100 defaults', () => {
    const script = pine.generatePineScript('Verify', pineCanvas(EMA_COND, enter({
        stopMode: 'percent', slPct: 2, tpMode: 'rr', tpRr: 2, sizeValue: 10,
    })));
    assert.doesNotMatch(script, /50 \/ posQty|100 \/ posQty/);
    assert.match(script, /stop=posEntry1 - \(posEntry1 \* 2 \/ 100\)/);
    assert.match(script, /limit=posEntry1 \+ \(\(posEntry1 \* 2 \/ 100\) \* 2\)/);
});

test('Pine risk_pct sizing uses stop distance with leverage cap', () => {
    const script = pine.generatePineScript('Verify', pineCanvas(EMA_COND, enter({
        sizeType: 'risk_pct', sizeValue: 1, stopMode: 'percent', slPct: 2, tpMode: 'rr', tpRr: 3,
    })));
    assert.match(script, /math\.min\(\(strategy\.equity \* 0\.01\) \/ \(close \* 2 \/ 100\)/);
    assert.doesNotMatch(script, /50 \/ posQty|100 \/ posQty/);
});

test('Pine ATR stop + ATR target + time exit are faithful, no stale PnL', () => {
    const script = pine.generatePineScript('Verify', pineCanvas(EMA_COND, enter({
        stopMode: 'atr', atrPeriod: 14, atrMult: 2, tpMode: 'atr', tpAtrMult: 3,
        timeExitBars: 15, sizeValue: 10,
    })));
    assert.match(script, /atrEntry1 := ta\.atr\(14\)/);
    assert.match(script, /stop=posEntry1 - \(atrEntry1 \* 2\)/);
    assert.match(script, /limit=posEntry1 \+ \(atrEntry1 \* 3\)/);
    assert.match(script, /bar_index - entryBar1 >= 15/);
    assert.doesNotMatch(script, /50 \/ posQty|100 \/ posQty/);
});

test('Pine fixed PnL mode still uses the configured PnL levels', () => {
    const script = pine.generatePineScript('Verify', pineCanvas(EMA_COND, enter({
        sizeType: 'fixed_usdt', sizeValue: 500, leverage: 3,
        stopMode: 'pnl', slPnl: 50, tpMode: 'pnl', tpPnl: 100,
    })));
    assert.match(script, /qty1 = \(500 \* 3\) \/ close/);
    assert.match(script, /stop=posEntry1 - \(50 \/ posQty1\)/);
    assert.match(script, /limit=posEntry1 \+ \(100 \/ posQty1\)/);
});

// ── Pine C4: distinct series, precedence, timeframes ─────────────────────
test('Pine duplicate indicator params get distinct series; ATR period honoured', () => {
    const script = pine.generatePineScript('Verify', pineCanvas([
        { id: 'c1', type: 'RSI', params: { period: 7, condition: '<', value: 30 } },
        { id: 'c2', type: 'RSI', params: { period: 21, condition: '>', value: 50 }, operator: 'AND' },
        { id: 'c3', type: 'ATR', params: { period: 30, condition: '>', value: 1 }, operator: 'AND' },
        { id: 'c4', type: 'MACD_HIST', params: { fastPeriod: 12, slowPeriod: 26, signalPeriod: 9, condition: 'above' }, operator: 'AND' },
        { id: 'c5', type: 'MACD_HIST', params: { fastPeriod: 5, slowPeriod: 35, signalPeriod: 5, condition: 'above' }, operator: 'AND' },
    ], enter({})));
    assert.match(script, /rsi_7 = ta\.rsi\(close, 7\)/);
    assert.match(script, /rsi_21 = ta\.rsi\(close, 21\)/);
    assert.match(script, /atr_30 = ta\.atr\(30\)/);
    assert.doesNotMatch(script, /ta\.atr\(14\)/);
    assert.match(script, /macdHist_12_26_9 =/);
    assert.match(script, /macdHist_5_35_5 =/);
});

test('Pine OR/AND precedence is Scanr left-to-right', () => {
    const expr = pine.condsToPine([
        { id: 'c1', type: 'RSI', params: { period: 14, condition: '<', value: 30 } },
        { id: 'c2', type: 'RSI', params: { period: 14, condition: '>', value: 70 }, operator: 'OR' },
        { id: 'c3', type: 'VOLUME_SPIKE', params: { multiplier: 2 }, operator: 'AND' },
    ], 'bullish');
    // (A or B) and C — fully parenthesised, not A or (B and C).
    assert.match(expr, /^\(\(\(rsi_14 < 30\) or \(rsi_14 > 70\)\) and \(volRatio >= 2\)\)$/);
});

test('Pine branch/block timeframes are gated with a WARNING, never silent', () => {
    const script = pine.generatePineScript('Verify', pineCanvas([
        { id: 'c1', type: 'RSI', timeframe: '1h', params: { period: 14, condition: '<', value: 30 } },
    ], enter({}), { branchTf: '15m' }));
    assert.match(script, /WARNING: branch\/block timeframes \(15m, 1h\)/);
    assert.match(script, /timeframe\.period == "15"/);
    assert.match(script, /timeframe\.period == "60"/);
});

test('Pine legacy blocks export sizing and points/RR protection', () => {
    const script = pine.generatePineScript('Verify', pineCanvas(EMA_COND, [
        { id: 'a1', type: 'ENTER_LONG', params: {} },
        { id: 'a2', type: 'POSITION_SIZE', params: { type: 'pct_capital', value: 25 } },
        { id: 'a3', type: 'STOP_LOSS', params: { type: 'points', value: 5 } },
        { id: 'a4', type: 'TAKE_PROFIT', params: { type: 'rr', value: 2 } },
    ]));
    assert.match(script, /qty1 = \(strategy\.equity \* 0\.25\) \/ close/);
    assert.match(script, /stop=posEntry1 - 5, limit=posEntry1 \+ \(5 \* 2\)/);
});

test('Pine strategy name is escaped', () => {
    const script = pine.generatePineScript('Bad "name"\n//@version=6', pineCanvas(EMA_COND, enter({})));
    assert.match(script, /strategy\("Bad 'name' \/\/@version=6"/);
    assert.equal((script.match(/^\/\/@version=/gm) || []).length, 1);
});

test('Pine TREND_MTF/ALIGN use closed HTF candles with band and warmup; ALIGN direction-aware', () => {
    const script = pine.generatePineScript('Verify', pineCanvas([
        { id: 'c1', type: 'TREND_ALIGN', params: { tfA: '1h', tfB: '4h', alignment: 'full' } },
    ], enter({ direction: 'short' })));
    assert.match(script, /request\.security\(syminfo\.tickerid, "60", \[close\[1\], ta\.ema\(close, 50\)\[1\], bar_index\], lookahead=barmerge\.lookahead_on\)/);
    assert.match(script, /mtf1hBars >= 100 and mtf1hClose < mtf1hEma50 \* 0\.998/);
    assert.match(script, /mtf4hBars >= 100 and mtf4hClose < mtf4hEma50 \* 0\.998/);
    assert.doesNotMatch(script, /1\.002/); // short branch: no bullish alignment
});

test('Pine HIGHER_HIGH/LOWER_LOW use stateful pivot tracking that can fire', () => {
    const script = pine.generatePineScript('Verify', pineCanvas([
        { id: 'c1', type: 'HIGHER_HIGH', params: {} },
        { id: 'c2', type: 'LOWER_LOW', params: {}, operator: 'AND' },
    ], enter({})));
    assert.match(script, /hhPivot = ta\.pivothigh\(high, 2, 2\)/);
    assert.match(script, /hhFormed := not na\(hhLastPivot\) and hhPivot > hhLastPivot/);
    assert.match(script, /llFormed := not na\(llLastPivot\) and llPivot < llLastPivot/);
});

test('Pine formula parity: CCI hlc3, volume excludes current, cross equality, = tolerance, PSAR/doji', () => {
    const script = pine.generatePineScript('Verify', pineCanvas([
        { id: 'c1', type: 'CCI', params: { period: 20, condition: 'above', value: 100 } },
        { id: 'c2', type: 'VOLUME_SPIKE', params: { multiplier: 2 }, operator: 'AND' },
        { id: 'c3', type: 'RSI_CROSS', params: { period: 14, level: 50, direction: 'cross_above' }, operator: 'AND' },
        { id: 'c4', type: 'RSI', params: { period: 14, condition: '=', value: 50 }, operator: 'AND' },
        { id: 'c5', type: 'PSAR', params: { step: 0.02, max: 0.2, condition: 'flip_bullish' }, operator: 'AND' },
        { id: 'c6', type: 'CANDLE_PATTERN', params: { pattern: 'doji' }, operator: 'AND' },
    ], enter({})));
    assert.match(script, /ta\.cci\(hlc3, 20\)/);
    assert.match(script, /volRatio = \(bar_index >= 20 and ta\.sma\(volume, 20\)\[1\] > 0\)/);
    assert.match(script, /\(rsi_14\[1\] < 50 and rsi_14 >= 50\)/);
    assert.match(script, /math\.abs\(rsi_14 - 50\) < math\.max\(0\.000001, math\.abs\(50\) \* 0\.005\)/);
    assert.match(script, /psarUp_0_02_0_2 = low > psar_0_02_0_2/);
    assert.match(script, /math\.abs\(close - open\) <= math\.max\(high - low, 0\.0001\) \* 0\.1/);
});

// ── Pine custom indicators ───────────────────────────────────────────────
const bandDef = (read) => ({
    steps: [
        { id: 'i', type: 'INPUT', params: { source: 'close' } },
        { id: 's', type: 'SMA', params: { period: 10 }, inputs: { input: 'i' } },
        { id: 'c', type: 'CONSTANT', params: { value: 2 } },
        { id: 'up', type: 'ADD', params: {}, inputs: { a: 's', b: 'c' } },
        { id: 'dn', type: 'SUBTRACT', params: {}, inputs: { a: 's', b: 'c' } },
        { id: 'out', type: 'OUTPUT', params: { style: 'band', bandRead: read }, inputs: { upper: 'up', lower: 'dn' } },
    ],
});
const smcDef = {
    steps: [
        { id: 'z', type: 'SMC_FVG', params: {}, inputs: {} },
        { id: 'c', type: 'SMC_ZONE_COUNT', params: {}, inputs: { zone: 'z' } },
        { id: 'out', type: 'OUTPUT', params: { style: 'line' }, inputs: { input: 'c' } },
    ],
};

test('Pine custom SMC is an honest false + WARNING, never an undeclared var', () => {
    pine.registerCustomIndicatorBlocks([
        { _id: 'aaa111', name: 'SMC thing', output: { style: 'line' }, pineEmbed: pineEmbed(smcDef, 'caaa111_') },
    ]);
    const script = pine.generatePineScript('Verify', pineCanvas([
        { id: 'c1', type: 'CUSTOM:aaa111', params: { condition: '>', value: 0 } },
    ], enter({})));
    assert.match(script, /WARNING: custom indicator "SMC thing" is not exportable to Pine/);
    assert.match(script, /false \/\/ WARNING: custom indicator "SMC thing"/);
    assert.doesNotMatch(script, /caaa111_out/);
});

test('Pine custom bandRead honoured with unique vars across customs', () => {
    pine.registerCustomIndicatorBlocks([
        { _id: 'bbb222', name: 'Band lower', output: { style: 'band', bandRead: 'lower' }, pineEmbed: pineEmbed(bandDef('lower'), 'cbbb222_') },
        { _id: 'ccc333', name: 'Band pct', output: { style: 'band', bandRead: 'percentB' }, pineEmbed: pineEmbed(bandDef('percentB'), 'cccc333_') },
    ]);
    assert.match(pine.BLOCK_DEFS['CUSTOM:bbb222'].summary({ condition: '<', value: 100 }), /band lower/);
    const script = pine.generatePineScript('Verify', pineCanvas([
        { id: 'c1', type: 'CUSTOM:bbb222', params: { condition: '<', value: 100 } },
        { id: 'c2', type: 'CUSTOM:ccc333', params: { condition: '=', value: 50 }, operator: 'AND' },
    ], enter({})));
    assert.match(script, /cbbb222_out = cbbb222_s5_dn/);
    assert.match(script, /cccc333_out = \(\(na\(cccc333_s4_up\)/);
    assert.match(script, /\(cbbb222_out < 100\)/);
    assert.match(script, /math\.abs\(cccc333_out - 50\) < math\.max\(0\.000000001/);
    // No shared step variables between the two embeds.
    const declared = [...script.matchAll(/^(\w+) =/gm)].map((m) => m[1]);
    assert.equal(new Set(declared).size, declared.length, `duplicate declarations: ${declared.join(',')}`);
});
