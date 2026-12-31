'use strict';

/**
 * Automated strategy backtesting engine.
 *
 * The simulation deliberately reuses the same block evaluator as the live bot
 * (strategyBot.__test) so a backtest answers "what would this strategy have
 * done?" rather than a second, diverging interpretation of the rules.
 *
 * Data comes from Binance USDT-M public klines. No exchange credentials are
 * needed and no order is ever placed.
 */

const {
    calcEMASeries,
    calcSMASeries,
    calcRSISeries,
    calcRSI,
    calcMACD,
    calcATR,
    calcBollingerBands,
    calcStochastic,
    calcVolumeRatio,
    calcADX,
    calcSupertrend,
    calcIchimoku,
    calcVWAP,
    calcStochRSI,
    calcCCI,
    calcWilliamsR,
    calcMFI,
    calcOBV,
    calcPSAR,
} = require('./utils/indicators');

const bot = require('./strategyBot');
const { StrategyBacktest, CustomIndicator } = require('./models');
const customEngine = require('./utils/customIndicators');
const forexData = require('./forexData');
const instruments = require('./instruments');
const forexMath = require('./utils/forexMath');

const {
    evaluateConditionBlocks,
    findMatchingIfBranch,
    findExitAction,
    resolveProtection,
    calculateQuantity,
    calculateEntryQuantity,
    getEntryBlock,
    getEntryDirection,
    getEntryLeverage,
    isWithinTradingMinutes,
    getNeededPeriods,
    getStrategyTimeframes,
    resolveEntryAtr,
    mtfTrendFromCloses,
    assertProtectionPlan,
    assertForexProtectionPlan,
} = bot.__test;

const BINANCE_FAPI = 'https://fapi.binance.com/fapi/v1/klines';
const TF_MS = {
    '1m': 60 * 1000,
    '3m': 3 * 60 * 1000,
    '5m': 5 * 60 * 1000,
    '15m': 15 * 60 * 1000,
    '30m': 30 * 60 * 1000,
    '1h': 60 * 60 * 1000,
    '2h': 2 * 60 * 60 * 1000,
    '4h': 4 * 60 * 60 * 1000,
    '1d': 24 * 60 * 60 * 1000,
    '1w': 7 * 24 * 60 * 60 * 1000,
};
const DEFAULT_PRIMARY_BARS = 20000;
const WARMUP_BARS = 450;       // minimum warmup; raised per-strategy below
// VERIFY-C5: the live bot evaluates on 1199 closed bars (fetch 1200, drop the
// forming bar). The backtest snapshot window aligns to that whenever the
// strategy can observe the difference (long periods, SMC zones); otherwise a
// 400-bar window is kept for speed, which is indistinguishable for the
// short-period indicators (EMA/SMA/RSI are full-history regardless).
const LIVE_SNAPSHOT_BARS = 1199;
const SNAPSHOT_WINDOW = 400;

// Largest lookback any block in the strategy can observe, from period-like
// params (period/fastPeriod/slowPeriod/tenkan/kijun/senkouB/atrPeriod…).
function maxBlockPeriod(blocks) {
    let max = 0;
    for (const block of blocks || []) {
        for (const [key, value] of Object.entries(block?.params || {})) {
            if (!/(period|tenkan|kijun|senkou)/i.test(key)) continue;
            const n = Number(value);
            if (Number.isFinite(n) && n > max) max = n;
        }
    }
    return Math.round(max);
}

function warmupBarsFor(blocks) {
    // EMA500/RSI500/VWAP500 must already be valid on the first bar of the
    // requested range, so warmup covers the largest period used (+margin for
    // signal-line seeding), never less than the historical 450.
    return Math.max(WARMUP_BARS, maxBlockPeriod(blocks) + 60);
}

function snapshotWindowFor(blocks) {
    const usesSmc = (blocks || []).some((b) => String(b?.type || '').startsWith('SMC_'));
    if (usesSmc) return LIVE_SNAPSHOT_BARS;
    // 3× the largest period covers recursive seeding (MACD/ADX/Supertrend)
    // and full-window indicators (VWAP500 needs ≥500 bars in-window).
    return Math.min(LIVE_SNAPSHOT_BARS, Math.max(SNAPSHOT_WINDOW, maxBlockPeriod(blocks) * 3));
}
const MAX_TRADES = 5000;
const MAX_CURVE_POINTS = 800;
const RUN_TIMEOUT_MS = 120000;

const jobs = new Map();
// Cap simultaneous CPU-heavy simulations; extra runs wait in FIFO order.
const MAX_CONCURRENT_RUNS = Math.max(1, Math.min(16, Number(process.env.MAX_CONCURRENT_BACKTESTS) || 2));
const runQueue = [];
let activeRuns = 0;

const round = (v, d = 2) => (Number.isFinite(Number(v)) ? Math.round(Number(v) * (10 ** d)) / (10 ** d) : null);
const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

function normalizeTf(value, fallback = '5m') {
    const tf = String(value || '').toLowerCase();
    return TF_MS[tf] ? tf : fallback;
}

function tfMs(tf) {
    return TF_MS[tf] || TF_MS['5m'];
}

function makeIndicatorParams(custom) {
    return {
        rsiPeriod: 14,
        atrPeriod: 14,
        stochKPeriod: 14,
        stochDPeriod: 3,
        bbPeriod: 20,
        bbStdDev: 2,
        adxPeriod: 14,
        supertrendPeriod: 10,
        supertrendMultiplier: 3,
        ichimokuTenkan: 9,
        ichimokuKijun: 26,
        ichimokuSenkouB: 52,
        vwapPeriod: 20,
        stochRsiRsiPeriod: 14,
        stochRsiStochPeriod: 14,
        stochRsiKPeriod: 3,
        stochRsiDPeriod: 3,
        cciPeriod: 20,
        williamsPeriod: 14,
        mfiPeriod: 14,
        obvEmaPeriod: 20,
        psarStep: 0.02,
        psarMax: 0.2,
        ...(custom || {}),
    };
}

function normalizeBlocks(strategy) {
    const blocks = strategy.blocks || {};
    const filters = blocks.filters || [];
    let ifBlocks = blocks.ifBlocks;
    if (!Array.isArray(ifBlocks)) {
        ifBlocks = [{ type: 'if', conditions: blocks.conditions || [], actions: blocks.actions || [] }];
    }
    const exitConditions = blocks.exitConditions || [];
    return { filters, ifBlocks, exitConditions };
}

function collectConditionBlocks(chain, out) {
    for (const block of chain || []) {
        out.push(...(block.conditions || []));
        collectConditionBlocks(block.children || [], out);
    }
}

function collectBlockTypes(chain, filters, exitConditions, types = new Set(), actions = new Set()) {
    for (const block of [...(filters || []), ...(exitConditions || [])]) {
        if (block?.type) types.add(block.type);
    }
    for (const block of chain || []) {
        if (block?.type) types.add(block.type);
        for (const condition of block.conditions || []) {
            if (condition?.type) types.add(condition.type);
        }
        for (const action of block.actions || []) {
            if (action?.type) actions.add(action.type);
        }
        collectBlockTypes(block.children || [], [], [], types, actions);
    }
    return { types, actions };
}

// ── Historical data ───────────────────────────────────────────

// One Binance klines page. Retries once on a dropped/slow connection so a
// brief network blip does not fail a whole backtest; a rejected symbol or a
// rate-limit answer is turned into a plain sentence the UI can show.
async function fetchKlinesPage(url, symbol, interval) {
    let lastError = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
            const response = await fetch(url, { signal: AbortSignal.timeout(20000) });
            if (response.ok) return { rows: await response.json() };
            if (response.status === 400 || response.status === 404 || response.status === 451) {
                return {
                    error: `Binance has no ${interval} futures candles for ${symbol} in this range. Check the symbol and dates.`,
                };
            }
            if (response.status === 429 || response.status === 418) {
                return { error: 'Binance is rate limiting historical data right now. Wait a minute and run it again.' };
            }
            lastError = new Error(`HTTP ${response.status}`);
        } catch (error) {
            lastError = error;
        }
        if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 800));
    }
    const detail = String(lastError?.message || '').toLowerCase();
    if (detail.includes('aborted') || detail.includes('timeout') || detail.includes('fetch failed')) {
        return {
            error: `Could not reach Binance for ${symbol} ${interval} data. Check the internet connection and run it again.`,
        };
    }
    return { error: `Historical ${interval} data for ${symbol} could not be loaded. Run it again in a moment.` };
}

async function fetchKlinesRange(symbol, interval, startMs, endMs, maxBars = DEFAULT_PRIMARY_BARS) {
    const out = [];
    let cursor = Math.max(0, Math.floor(startMs));
    const end = Math.floor(endMs);
    let guard = 0;
    while (cursor < end && out.length < maxBars && guard < 80) {
        guard += 1;
        const url = `${BINANCE_FAPI}?symbol=${encodeURIComponent(symbol)}&interval=${interval}&startTime=${cursor}&endTime=${end}&limit=1500`;
        const page = await fetchKlinesPage(url, symbol, interval);
        if (page.error) throw new Error(page.error);
        const rows = page.rows;
        if (!Array.isArray(rows) || !rows.length) break;
        for (const row of rows) {
            const time = Number(row[0]);
            if (out.length && time <= out[out.length - 1].time) continue;
            out.push({
                time,
                open: Number(row[1]),
                high: Number(row[2]),
                low: Number(row[3]),
                close: Number(row[4]),
                volume: Number(row[5]),
            });
            if (out.length >= maxBars) break;
        }
        if (rows.length < 1500) break;
        const lastTime = Number(rows[rows.length - 1][0]);
        const next = lastTime + tfMs(interval);
        if (!Number.isFinite(next) || next <= cursor) break;
        cursor = next;
    }
    return out;
}

// ── Indicator snapshots ───────────────────────────────────────

function buildIndicatorSnapshot(candles, opts = {}) {
    const ip = makeIndicatorParams(opts.indicatorParams);
    const closes = candles.map((c) => c.close);
    const price = closes[closes.length - 1] ?? 0;

    const emas = {}; const emasPrev = {};
    for (const period of opts.emaPeriods || []) {
        const series = calcEMASeries(closes, Number(period));
        emas[period] = closes.length >= Number(period) ? series[series.length - 1] : null;
        emasPrev[period] = closes.length - 1 >= Number(period) ? series[series.length - 2] : null;
    }
    const smas = {}; const smasPrev = {};
    for (const period of opts.smaPeriods || []) {
        const series = calcSMASeries(closes, Number(period));
        smas[period] = series[series.length - 1] ?? null;
        smasPrev[period] = series[series.length - 2] ?? null;
    }
    // BOT-30 parity: per-period ATR map like the live snapshot, so an entry's
    // own atrPeriod (and each ATR block's) resolves in backtests too.
    const atrByPeriod = {};
    for (const raw of (opts.atrPeriods || ip.atrPeriods || [])) {
        const period = Math.max(1, Math.round(Number(raw) || 14));
        if (atrByPeriod[period] === undefined) atrByPeriod[period] = calcATR(candles, period);
    }

    return {
        symbol: opts.symbol || null,
        price,
        now: opts.now,
        rsi: calcRSI(closes, ip.rsiPeriod),
        prevRsi: calcRSI(closes.slice(0, -1), ip.rsiPeriod),
        macd: calcMACD(closes, ip.macdFast ?? 12, ip.macdSlow ?? 26, ip.macdSignal ?? 9),
        atr: calcATR(candles, ip.atrPeriod),
        atrByPeriod,
        volumeRatio: calcVolumeRatio(candles),
        emas,
        emasPrev,
        smas,
        smasPrev,
        stoch: calcStochastic(candles, ip.stochKPeriod, ip.stochDPeriod),
        bb: calcBollingerBands(closes, ip.bbPeriod, ip.bbStdDev),
        adx: calcADX(candles, ip.adxPeriod),
        supertrend: calcSupertrend(candles, ip.supertrendPeriod, ip.supertrendMultiplier),
        ichimoku: calcIchimoku(candles, ip.ichimokuTenkan, ip.ichimokuKijun, ip.ichimokuSenkouB),
        vwap: calcVWAP(candles, ip.vwapPeriod),
        stochRsi: calcStochRSI(candles, ip.stochRsiRsiPeriod, ip.stochRsiStochPeriod, ip.stochRsiKPeriod, ip.stochRsiDPeriod),
        cci: calcCCI(candles, ip.cciPeriod),
        williamsR: calcWilliamsR(candles, ip.williamsPeriod),
        mfi: calcMFI(candles, ip.mfiPeriod),
        obv: calcOBV(candles, ip.obvEmaPeriod),
        psar: calcPSAR(candles, ip.psarStep, ip.psarMax),
        indicatorParams: ip,
        trend1h: opts.trend1h || 'neutral',
        trend4h: opts.trend4h || 'neutral',
        trendMtf: opts.trendMtf || {},
        candles5m: candles,
        externalSignals: [],
        _pendingSignal: null,
        _logMsgs: [],
    };
}

// VERIFY-C2: TREND_MTF/TREND_ALIGN use the live definition verbatim
// (mtfTrendFromCloses: price vs EMA50, ±0.2% band, 100-close warmup, EMA
// seeded over at most the last 200 closed bars — the live fetch window).
// TREND_1H/TREND_4H keep the separate live EMA12/26 definition (getTrend),
// so both series are built per timeframe and never conflated.
function buildTrendSeries(candles) {
    if (!candles.length) return [];
    const closes = candles.map((c) => c.close);
    return candles.map((_, i) => mtfTrendFromCloses(closes.slice(Math.max(0, i - 199), i + 1)));
}

function buildLegacyTrendSeries(candles) {
    if (!candles.length) return [];
    const closes = candles.map((c) => c.close);
    return candles.map((_, i) => {
        // Live getTrend sees at most the last 200 closed bars.
        const window = closes.slice(Math.max(0, i - 199), i + 1);
        if (window.length < 78) return 'neutral'; // STRAT-12 EMA26 warmup
        const ema12 = calcEMASeries(window, 12);
        const ema26 = calcEMASeries(window, 26);
        const a = ema12[ema12.length - 1];
        const b = ema26[ema26.length - 1];
        if (a == null || b == null || b === 0) return 'neutral';
        const diff = (a - b) / b;
        return diff > 0.002 ? 'bullish' : diff < -0.002 ? 'bearish' : 'neutral';
    });
}

function latestClosedIndex(candles, ms, time) {
    let lo = 0;
    let hi = candles.length - 1;
    let answer = -1;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (candles[mid].time + ms <= time + 1) {
            answer = mid;
            lo = mid + 1;
        } else {
            hi = mid - 1;
        }
    }
    return answer;
}

function trendAt(series, time, kind = 'trend') {
    if (!series || !series.candles?.length) return 'neutral';
    const idx = latestClosedIndex(series.candles, series.ms, time);
    return idx >= 0 ? (series[kind]?.[idx] || 'neutral') : 'neutral';
}

// EMA, SMA and RSI are recursive: their value depends on where the series
// starts. Seeding them inside the 400-bar snapshot window made EMA(200) drift
// by a few dollars, so a "price above EMA(200)" filter flipped near the line
// and took trades it should have skipped. Compute these three over every
// candle the run fetched (once per timeframe) and read the value at the bar.
function buildHistorySeries(candles, emaPeriods, smaPeriods, rsiPeriods) {
    const closes = candles.map((c) => c.close);
    const emas = {};
    for (const period of emaPeriods) emas[period] = calcEMASeries(closes, Number(period));
    const smas = {};
    for (const period of smaPeriods) smas[period] = calcSMASeries(closes, Number(period));
    const rsiByPeriod = {};
    for (const period of rsiPeriods) rsiByPeriod[period] = calcRSISeries(closes, Number(period));
    return { closes, emas, smas, rsiByPeriod };
}

function getSnapshot(data, time, ctx) {
    if (!data) return null;
    const idx = latestClosedIndex(data.candles, data.ms, time);
    if (idx < 0) return null;
    if (data.snapshots.has(idx)) return data.snapshots.get(idx);

    const start = Math.max(0, idx - (ctx.snapshotWindow || SNAPSHOT_WINDOW) + 1);
    const window = data.candles.slice(start, idx + 1);
    const trendMtf = {};
    for (const [tf, series] of Object.entries(ctx.trendSeries || {})) {
        trendMtf[tf] = trendAt(series, time);
    }
    const snapshot = buildIndicatorSnapshot(window, {
        symbol: ctx.symbol,
        emaPeriods: ctx.emaPeriods,
        smaPeriods: ctx.smaPeriods,
        atrPeriods: ctx.atrPeriods,
        indicatorParams: ctx.indicatorParams,
        now: time,
        trend1h: trendAt(ctx.trendSeries?.['1h'], time, 'legacyTrend'),
        trend4h: trendAt(ctx.trendSeries?.['4h'], time, 'legacyTrend'),
        trendMtf,
    });

    // Attach custom indicator values at this bar (full-history series).
    if (data.customIndicators) {
        snapshot.customIndicators = {};
        for (const [id, entry] of Object.entries(data.customIndicators)) {
            const values = entry.values || [];
            snapshot.customIndicators[id] = {
                values: [idx > 0 ? values[idx - 1] : null, values[idx]],
                isBoolean: entry.isBoolean,
                meta: entry.meta,
                label: entry.label,
            };
        }
    }

    // Overwrite the window-seeded values with the full-history ones.
    const hist = data.history;
    if (hist) {
        snapshot.price = hist.closes[idx];
        const rsiNow = hist.rsi[idx];
        const rsiPrev = idx > 0 ? hist.rsi[idx - 1] : null;
        snapshot.rsi = rsiNow == null ? null : rsiNow;
        snapshot.prevRsi = rsiPrev == null ? null : rsiPrev;
        snapshot.rsiByPeriod = {};
        for (const [period, series] of Object.entries(hist.rsiByPeriod || {})) {
            snapshot.rsiByPeriod[period] = {
                value: series[idx] == null ? null : series[idx],
                prev: idx > 0 && series[idx - 1] != null ? series[idx - 1] : null,
            };
        }
        for (const period of Object.keys(snapshot.emas || {})) {
            const series = hist.emas[period];
            if (series) {
                snapshot.emas[period] = idx + 1 >= Number(period) ? series[idx] : null;
                snapshot.emasPrev[period] = idx >= Number(period) ? series[idx - 1] : null;
            }
        }
        for (const period of Object.keys(snapshot.smas || {})) {
            const series = hist.smas[period];
            if (series) {
                snapshot.smas[period] = series[idx] ?? null;
                snapshot.smasPrev[period] = idx > 0 ? (series[idx - 1] ?? null) : null;
            }
        }
    }

    data.snapshots.set(idx, snapshot);
    return snapshot;
}

// ── Data preparation ──────────────────────────────────────────

function pktDayKey(ms) {
    return new Date(ms + 5 * 3600000).toISOString().slice(0, 10);
}

function pktMinutes(ms) {
    const d = new Date(ms + 5 * 3600000);
    return d.getUTCHours() * 60 + d.getUTCMinutes();
}

// Legacy trading-hours fields are "8", "08" or "08:30" (PKT, end-exclusive —
// same semantics as the TRADING_HOURS block and the live bot, VERIFY-C7).
function parseMinutes(value) {
    const m = String(value ?? '').trim().match(/^(\d{1,2})(?::(\d{2}))?$/);
    if (!m) return null;
    const mins = Number(m[1]) * 60 + Number(m[2] || 0);
    return mins >= 0 && mins < 1440 ? mins : null;
}

async function prepareData(strategy, config) {
    const primaryTf = normalizeTf(config.timeframe || strategy.timeframe || '15m');
    const primaryMs = tfMs(primaryTf);
    const symbol = String(config.symbol || '').toUpperCase();
    if (!symbol) throw new Error('Choose a symbol to backtest.');
    const isForex = config.assetClass === 'forex' || config.venue === 'oanda'
        || strategy.assetClass === 'forex' || strategy.venue === 'oanda';
    const instrument = isForex ? await instruments.getInstrument(symbol) : null;
    if (isForex && (!instrument || instrument.assetClass !== 'forex')) {
        throw new Error(`Unknown forex pair ${symbol}.`);
    }
    const accountCurrency = config.accountCurrency || (isForex ? 'USD' : 'USDT');
    const quoteToAccountRate = Number(config.quoteToAccountRate) > 0 ? Number(config.quoteToAccountRate) : 1;

    const requestedFrom = new Date(config.from).getTime();
    const requestedToRaw = new Date(config.to).getTime();
    const nowMs = Date.now();
    const requestedTo = Math.min(requestedToRaw, nowMs);
    if (!Number.isFinite(requestedFrom) || !Number.isFinite(requestedTo) || requestedTo <= requestedFrom) {
        throw new Error('Choose a valid date range.');
    }

    const maxRangeMs = DEFAULT_PRIMARY_BARS * primaryMs;
    const effectiveTo = Math.min(requestedTo, requestedFrom + maxRangeMs);
    if (effectiveTo - requestedFrom < 10 * primaryMs) {
        throw new Error('Date range is too short for this timeframe.');
    }
    const truncated = effectiveTo < requestedTo;

    const { filters, ifBlocks, exitConditions } = normalizeBlocks(strategy);
    const conditionBlocks = [...filters, ...exitConditions];
    collectConditionBlocks(ifBlocks, conditionBlocks);
    const entryActionBlocks = [];
    const collectEntryActions = (chain) => {
        for (const b of chain || []) {
            entryActionBlocks.push(...(b.actions || []));
            collectEntryActions(b.children || []);
        }
    };
    collectEntryActions(ifBlocks);
    const needed = getNeededPeriods([...conditionBlocks, ...entryActionBlocks]);
    const indicatorParams = makeIndicatorParams(needed.indicatorParams);
    // VERIFY-C5: warmup/snapshot sized from the strategy's largest period.
    const allBlocks = [...conditionBlocks, ...entryActionBlocks];
    const warmupBars = warmupBarsFor(allBlocks);
    const snapshotWindow = snapshotWindowFor(allBlocks);
    const fetchLimit = DEFAULT_PRIMARY_BARS + warmupBars + 200;

    // VERIFY-C1: getStrategyTimeframes includes branch + per-block
    // (filter/exit/condition) timeframes; all of them are fetched here.
    const rawSignalTfs = getStrategyTimeframes(strategy).map((tf) => normalizeTf(tf, primaryTf));
    const allSignalTfs = [...new Set([primaryTf, ...rawSignalTfs])];
    const signalTimeframes = allSignalTfs.slice(0, 8);
    const mtfTfs = (needed.mtfTimeframes || []).map((tf) => normalizeTf(tf, '4h'));
    const timeframes = [...new Set([
        primaryTf,
        ...signalTimeframes,
        ...mtfTfs,
        '1h',
        '4h',
    ])].filter((tf) => TF_MS[tf]);

    const warnings = [];
    if (allSignalTfs.length > signalTimeframes.length) {
        warnings.push(`This strategy uses ${allSignalTfs.length} distinct timeframes; only the first ${signalTimeframes.length} (${signalTimeframes.join(', ')}) were fetched, so blocks on the others cannot fire in this backtest. Reduce the number of branch/block timeframes to 8 or fewer.`);
    }
    if (truncated) {
        warnings.push(`Range capped at ${DEFAULT_PRIMARY_BARS.toLocaleString('en-US')} ${primaryTf} candles for performance.`);
    }
    const coinList = (strategy.coins || []).filter(Boolean);
    if (coinList.length > 1) {
        warnings.push(`This strategy lists ${coinList.length} coins; this run tests ${symbol} only.`);
    }
    const { types, actions } = collectBlockTypes(ifBlocks, filters, exitConditions);
    if (types.has('TRADINGVIEW_SIGNAL')) {
        warnings.push('TradingView signal blocks cannot fire in a historical backtest.');
    }
    const allActions = [];
    const collectActions = (chain) => {
        for (const b of chain || []) {
            allActions.push(...(b.actions || []));
            collectActions(b.children || []);
        }
    };
    collectActions(ifBlocks);
    if (types.has('STOP_LOSS') || types.has('TAKE_PROFIT') || actions.has('STOP_LOSS') || actions.has('TAKE_PROFIT')) {
        // Signal-based protection needs a webhook level that does not exist here.
        if (allActions.some((a) => (a.type === 'STOP_LOSS' || a.type === 'TAKE_PROFIT') && a.params?.type === 'signal')) {
            warnings.push('Signal-based SL/TP needs a TradingView alert; those levels are skipped in backtests.');
        }
    }
    if (allActions.some((a) => a.type === 'ENTER_POSITION'
        && (a.params?.stopMode || 'pnl') === 'pnl'
        && a.params?.sizeType !== 'risk_pct'
        && (!a.params?.tpMode || a.params.tpMode === 'pnl')
        && Number(a.params?.slPnl) <= 0 && Number(a.params?.tpPnl) <= 0
        && !(Number(a.params?.timeExitBars) > 0))) {
        warnings.push('An Enter Position block has no SL/TP target; those positions only close on exit rules or at the end of the data.');
    }

    // Fetch all required timeframes in parallel. Each one gets its own warmup.
    // Settle every fetch before reporting a failure: with Promise.all the first
    // rejection won, so a 1h run on a bad symbol reported "no 4h futures
    // candles" (the 4h context series simply answered first). Prefer the
    // primary timeframe's error — that is the one the user actually asked for.
    const fetchResults = await Promise.allSettled(timeframes.map(async (tf) => {
        const ms = tfMs(tf);
        const warmupStart = requestedFrom - warmupBars * ms;
        let candles;
        if (isForex) {
            const lookback = forexData.lookbackDays(tf);
            if (lookback) {
                const earliest = Date.now() - lookback * 86400000;
                const wantedStart = requestedFrom - warmupBars * ms;
                if (wantedStart < earliest) {
                    warnings.push(`Free forex ${tf} data only goes back about ${lookback} days; this run starts at the earliest available candle.`);
                }
            }
            try {
                candles = await forexData.getCandlesRange(symbol, tf, warmupStart, effectiveTo, { maxBars: fetchLimit });
            } catch (e) {
                throw new Error(`Forex historical ${symbol} ${tf} candles could not be loaded: ${e.message}`);
            }
        } else {
            candles = await fetchKlinesRange(symbol, tf, warmupStart, effectiveTo, fetchLimit);
        }
        return [tf, { tf, ms, candles, snapshots: new Map() }];
    }));
    const failedFetches = fetchResults
        .map((result, index) => (result.status === 'rejected' ? { tf: timeframes[index], reason: result.reason } : null))
        .filter(Boolean);
    if (failedFetches.length) {
        const primaryFailure = failedFetches.find((failure) => failure.tf === primaryTf);
        throw (primaryFailure || failedFetches[0]).reason;
    }
    const fetched = fetchResults.map((result) => result.value);

    const data = new Map(fetched);
    const primary = data.get(primaryTf);
    if (!primary || primary.candles.length < 60) {
        throw new Error(`Not enough historical ${primaryTf} candles for ${symbol} in this range.`);
    }

    // Full-history EMA/SMA/RSI per timeframe (see buildHistorySeries).
    const emaPeriods = needed.emaPeriods || [];
    const smaPeriods = needed.smaPeriods || [];
    const rsiPeriods = [...new Set([indicatorParams.rsiPeriod || 14, ...(needed.rsiPeriods || [])])];
    for (const series of data.values()) {
        if (series.candles.length) {
            series.history = buildHistorySeries(series.candles, emaPeriods, smaPeriods, rsiPeriods);
            // Keep the legacy single-series field for the primary RSI period.
            series.history.rsi = series.history.rsiByPeriod[indicatorParams.rsiPeriod || 14];
        }
    }

    // Custom Indicator Builder series referenced by condition blocks.
    const customIds = [...new Set(conditionBlocks
        .filter((b) => customEngine.isCustomBlockType(b?.type))
        .map((b) => customEngine.customIdFromBlock(b))
        .filter(Boolean))];
    if (customIds.length && strategy.userId) {
        let customDefs = [];
        try {
            customDefs = await CustomIndicator.find({
                userId: strategy.userId,
                _id: { $in: customIds.filter((id) => /^[a-f0-9]{24}$/i.test(id)) },
            }).lean();
        } catch (_) { customDefs = []; }
        if (!customDefs.length) {
            warnings.push('This strategy references custom indicators that could not be loaded.');
        }
        for (const def of customDefs) {
            for (const series of data.values()) {
                if (!series.candles.length) continue;
                if (!series.customIndicators) series.customIndicators = {};
                try {
                    const computed = customEngine.computeForCondition(def, series.candles, {
                        allowLookAhead: false,
                        timeoutMs: customEngine.LIMITS.COMPUTE_TIMEOUT_MS,
                    });
                    series.customIndicators[String(def._id)] = {
                        ...computed, label: def.name,
                    };
                } catch (err) {
                    warnings.push(`Custom indicator "${def.name}" skipped: ${err.message}`);
                }
            }
        }
    }

    const trendSeries = {};
    for (const tf of new Set([...mtfTfs, '1h', '4h'])) {
        const series = data.get(tf);
        if (series && series.candles.length) {
            trendSeries[tf] = {
                candles: series.candles,
                ms: series.ms,
                trend: buildTrendSeries(series.candles),
                legacyTrend: buildLegacyTrendSeries(series.candles),
            };
        }
    }

    let startIndex = primary.candles.findIndex((c) => c.time >= requestedFrom);
    if (startIndex < 0) startIndex = Math.max(0, primary.candles.length - 2);
    const warmupAvailable = startIndex;
    startIndex = Math.max(startIndex, Math.min(30, primary.candles.length - 5));
    if (warmupAvailable < 100) {
        warnings.push('Only a short warmup was available, so early indicator values may be less reliable.');
    } else if (warmupAvailable < warmupBars) {
        warnings.push(`Only ${warmupAvailable} warmup candles were available before the start date (this strategy's longest period wants ${warmupBars}), so long-period indicators may start later than they would live.`);
    }
    if (startIndex >= primary.candles.length - 2) {
        throw new Error(`Not enough ${primaryTf} candles for ${symbol} after warmup. Try a later start date or a higher timeframe.`);
    }

    return {
        primaryTf,
        primaryMs,
        symbol,
        requestedFrom,
        requestedTo,
        effectiveFrom: requestedFrom,
        effectiveTo,
        truncated,
        filters,
        ifBlocks,
        exitConditions,
        signalTimeframes,
        data,
        primary,
        trendSeries,
        startIndex,
        emaPeriods: needed.emaPeriods || [],
        smaPeriods: needed.smaPeriods || [],
        atrPeriods: needed.atrPeriods || [],
        warmupBars,
        snapshotWindow,
        indicatorParams,
        warnings,
        candleCount: Math.max(0, primary.candles.length - startIndex),
        isForex,
        instrument,
        accountCurrency,
        quoteToAccountRate,
    };
}

// ── Simulation ────────────────────────────────────────────────

function buildIndicatorsAt(prepared, index, ctx) {
    const bar = prepared.primary.candles[index];
    if (!bar) return null;
    const closeTime = bar.time + prepared.primaryMs;
    const primary = getSnapshot(prepared.primary, closeTime, ctx);
    if (!primary) return null;
    const byTimeframe = {};
    for (const tf of prepared.signalTimeframes) {
        const series = prepared.data.get(tf);
        // VERIFY-C1: no silent primary fallback — a timeframe with no closed
        // bar yet is absent, so blocks on it fail closed for that bar.
        const snap = series ? getSnapshot(series, closeTime, ctx) : null;
        if (snap) byTimeframe[tf] = snap;
    }
    byTimeframe[prepared.primaryTf] = primary;
    primary.byTimeframe = byTimeframe;
    primary.now = closeTime;
    return primary;
}

function applyEntrySlippage(price, side, slippageRate) {
    return side === 'LONG' ? price * (1 + slippageRate) : price * (1 - slippageRate);
}

function applyExitSlippage(price, side, slippageRate) {
    return side === 'LONG' ? price * (1 - slippageRate) : price * (1 + slippageRate);
}

function sizePosition({ equity, entryPrice, sl, actions, riskPct, atr = 0, fx = null }) {
    if (!(entryPrice > 0) || !(equity > 0)) return 0;
    const entryBlock = getEntryBlock(actions);
    if (fx) {
        if (entryBlock?.type !== 'ENTER_POSITION') return 0;
        const sized = forexMath.calculateForexPositionSize({
            entryBlock, price: entryPrice, atr, balance: equity,
            instrument: fx.instrument, accountCurrency: fx.accountCurrency, quoteToAccountRate: fx.quoteToAccountRate,
        });
        return sized.units > 0 ? sized.units : 0;
    }
    if (entryBlock?.type === 'ENTER_POSITION') {
        return calculateEntryQuantity(entryBlock, entryPrice, equity, atr);
    }

    const sizeBlock = (actions || []).find((b) => b.type === 'POSITION_SIZE');
    let qty = 0;
    if (sizeBlock && Number(sizeBlock.params?.value) > 0) {
        qty = calculateQuantity(sizeBlock, entryPrice, equity);
    }
    if (!(qty > 0) && sl != null && riskPct > 0) {
        const riskPerUnit = Math.abs(entryPrice - sl);
        if (riskPerUnit > 0) qty = (equity * riskPct / 100) / riskPerUnit;
    }
    if (!(qty > 0)) qty = (equity * 0.10) / entryPrice;
    // Keep legacy (unleveraged) strategies from opening more than equity.
    const maxQty = equity / entryPrice;
    qty = Math.min(qty, maxQty);
    return Number.isFinite(qty) && qty > 0 ? qty : 0;
}

function checkProtection(position, bar, options = {}) {
    const long = position.side === 'LONG';
    const sl = position.sl;
    const tp = position.tp;
    // VERIFY-C6: estimated liquidation level (margin-based, see openPosition).
    // It acts as a hard stop the venue enforces before any wider SL; a gap
    // through it fills AT the liquidation price so loss caps at margin.
    const liq = Number.isFinite(Number(position.liquidationPrice)) && Number(position.liquidationPrice) > 0
        ? Number(position.liquidationPrice) : null;

    // Gaps are decisive: whatever the bar opens through was filled first.
    // Without this, a bar that opens above a long target and later dips
    // through the stop would incorrectly be booked as a stop-out.
    if (long) {
        if (tp != null && bar.open >= tp) return { price: bar.open, reason: 'tp', gap: true };
        if (liq != null && bar.open <= liq) return { price: liq, reason: 'liquidation', gap: true };
        if (sl != null && bar.open <= sl) return { price: bar.open, reason: 'sl', gap: true };
    } else {
        if (tp != null && bar.open <= tp) return { price: bar.open, reason: 'tp', gap: true };
        if (liq != null && bar.open >= liq) return { price: liq, reason: 'liquidation', gap: true };
        if (sl != null && bar.open >= sl) return { price: bar.open, reason: 'sl', gap: true };
    }

    // Effective stop = whichever of SL / liquidation is encountered first.
    let stop = sl;
    let stopReason = 'sl';
    if (liq != null && (stop == null || (long ? liq > stop : liq < stop))) {
        stop = liq;
        stopReason = 'liquidation';
    }
    const slHit = stop != null && (long ? bar.low <= stop : bar.high >= stop);
    const tpHit = tp != null && (long ? bar.high >= tp : bar.low <= tp);

    if (slHit && tpHit) {
        // OHLC data cannot tell us which level came first. Keep the default
        // conservative (stop first) but expose the ambiguity so the UI can
        // warn the user and offer a different policy.
        const policy = options.bothPolicy || 'worst';
        if (policy === 'best') return { price: tp, reason: 'tp', ambiguous: true };
        if (policy === 'nearest') {
            const dSl = Math.abs(bar.open - stop);
            const dTp = Math.abs(bar.open - tp);
            return dTp < dSl
                ? { price: tp, reason: 'tp', ambiguous: true }
                : { price: stop, reason: stopReason, ambiguous: true };
        }
        return { price: stop, reason: stopReason, ambiguous: true };
    }

    if (slHit) return { price: stop, reason: stopReason };
    if (tpHit) return { price: tp, reason: 'tp' };
    return null;
}

async function simulate(prepared, strategy, config, hooks = {}) {
    const {
        filters, ifBlocks, exitConditions, primary, primaryMs, trendSeries,
        signalTimeframes, emaPeriods, smaPeriods, indicatorParams,
        isForex = false, instrument = null, accountCurrency = 'USDT', quoteToAccountRate = 1,
    } = prepared;

    const startBalance = Number(config.startBalance) > 0 ? Number(config.startBalance) : 10000;
    const riskPct = clamp(Number(config.riskPct) || 1, 0.01, 100);
    const feeRate = clamp(Number(config.feeRate) || 0, 0, 0.02);
    const slippageRate = clamp(Number(config.slippageRate) || 0, 0, 0.02);
    const fxRate = Number(quoteToAccountRate) > 0 ? Number(quoteToAccountRate) : 1;
    const fx = isForex ? { instrument, accountCurrency, quoteToAccountRate: fxRate } : null;
    const fxMarginRate = isForex && instrument ? forexMath.marginRateFor(instrument) : null;
    const fxLeverage = fxMarginRate > 0 ? Math.max(1, Math.round(1 / fxMarginRate)) : 1;
    const spreadPips = isForex ? clamp(Number(config.spreadPips) || 0, 0, 1000) : 0;
    const fxPipSize = isForex && instrument ? forexMath.pipSizeFor(instrument) : null;
    const halfSpread = fxPipSize > 0 ? (spreadPips * fxPipSize) / 2 : 0;
    const bothPolicy = ['worst', 'best', 'nearest'].includes(config.bothPolicy) ? config.bothPolicy : 'worst';
    const skipEntryCandleStops = config.skipEntryCandleStops === true;
    const maxTradesPerDay = Number(config.maxTradesPerDay) > 0
        ? Number(config.maxTradesPerDay)
        : (Number(strategy.maxTradesPerDay) > 0 ? Number(strategy.maxTradesPerDay) : 3);
    const drawdownLimit = Number.isFinite(Number(config.dailyDrawdownLimit))
        ? Number(config.dailyDrawdownLimit)
        : (Number(strategy.dailyDrawdownLimit) || 0);
    // VERIFY-C7: max drawdown guard (live stops the bot) enforced in backtest.
    const maxDrawdownLimit = Number.isFinite(Number(config.maxDrawdownLimit))
        ? Number(config.maxDrawdownLimit)
        : (Number(strategy.maxDrawdownLimit) || 0);
    const hoursFrom = parseMinutes(strategy.tradingHoursFrom);
    const hoursTo = parseMinutes(strategy.tradingHoursTo);
    const hasTradingHours = hoursFrom != null && hoursTo != null;

    const candles = primary.candles;
    const lastIndex = candles.length - 1;
    const ctx = {
        trendSeries, emaPeriods, smaPeriods, indicatorParams, symbol: prepared.symbol,
        atrPeriods: prepared.atrPeriods || [], snapshotWindow: prepared.snapshotWindow,
    };
    const warnings = new Set(prepared.warnings || []);
    if (isForex && spreadPips > 0) warnings.add(`Forex fills use a ${spreadPips.toFixed(2)} pip spread (${instrument?.symbol || 'pair'}): buys fill at ask, sells at bid.`);
    const trades = [];
    const equityCurve = [];
    const drawdownCurve = [];

    let equity = startBalance;
    let peak = equity;
    let maxDD = 0;
    let lastDD = 0;
    let position = null;
    let closedThisBar = false;
    let stoppedReason = '';
    // VERIFY-C7 guard state, mirroring live semantics.
    let peakRealisedEquity = startBalance;
    const realisedByDay = new Map();
    let alertSignals = 0;
    const startedAt = Date.now();
    const sampleEvery = Math.max(1, Math.ceil((lastIndex - prepared.startIndex + 1) / MAX_CURVE_POINTS));

    let daily = { key: '', trades: 0, pnl: 0, blocked: false };
    function ensureDay(ms) {
        const key = pktDayKey(ms);
        if (daily.key !== key) daily = { key, trades: 0, pnl: 0, blocked: false };
    }
    function withinHours(ms) {
        if (!hasTradingHours) return true;
        return isWithinTradingMinutes(pktMinutes(ms), hoursFrom, hoursTo);
    }

    function pushPoint(time, value, dd) {
        equityCurve.push({ t: time, e: round(value, 2) });
        drawdownCurve.push({ t: time, d: round(dd, 2) });
    }

    function openPosition({ side, entryPrice, entryTime, entryBar, sl, tp, qty, leverage = 1, timeExitBars = 0 }) {
        const notional = qty * entryPrice;
        const entryFee = notional * feeRate;
        const initialRisk = sl != null ? Math.abs(entryPrice - sl) * qty * (isForex ? fxRate : 1) : null;
        const margin = isForex
            ? forexMath.estimateForexMargin({ units: qty, price: entryPrice, instrument, accountCurrency, quoteToAccountRate: fxRate })
            : (leverage > 0 ? notional / leverage : notional);
        // VERIFY-C6: estimated isolated-margin liquidation price. Loss budget
        // = margin − maintenance margin (0.5% of notional, typical first-tier
        // rate) − entry fee; the venue liquidates when unrealised loss eats
        // that budget. Unleveraged (margin ≥ notional) positions have no
        // liquidation level. This is an estimate — venue tiers/funding differ.
        let liquidationPrice = null;
        const notionalAccount = notional * (isForex ? fxRate : 1);
        if (margin > 0 && margin < notionalAccount && qty > 0) {
            const lossBudget = margin - 0.005 * notionalAccount - entryFee;
            if (lossBudget > 0) {
                const dist = lossBudget / (qty * (isForex ? fxRate : 1));
                const level = side === 'LONG' ? entryPrice - dist : entryPrice + dist;
                if (level > 0) liquidationPrice = level;
            }
        }
        return {
            side,
            entryPrice,
            entryTime,
            entryBar,
            size: qty,
            notional,
            margin,
            leverage,
            sl,
            tp,
            liquidationPrice,
            entryFee,
            initialRisk,
            timeExitBars: Math.max(0, Math.round(Number(timeExitBars) || 0)),
        };
    }

    function closePosition(pos, rawExit, exitTime, exitBar, reason, meta = {}) {
        let exitPrice = applyExitSlippage(rawExit, pos.side, slippageRate);
        // Forex exit: long closes at bid, short closes at ask (symmetric half-spread).
        if (isForex && halfSpread > 0) exitPrice += pos.side === 'LONG' ? -halfSpread : halfSpread;
        const exitNotional = exitPrice * pos.size;
        const fees = pos.entryFee + exitNotional * feeRate;
        const gross = (exitPrice - pos.entryPrice) * pos.size * (pos.side === 'LONG' ? 1 : -1) * (isForex ? fxRate : 1);
        let pnl = gross - fees;
        // VERIFY-C6: a liquidation can never lose more than the margin posted.
        if (reason === 'liquidation' && pos.margin > 0) pnl = Math.max(pnl, -pos.margin);
        equity += pnl;
        // VERIFY-C7: realised PnL attributed to the PKT day of the exit
        // (live: closedAt day), tracked per day for the daily guard.
        const exitDay = pktDayKey(exitTime);
        realisedByDay.set(exitDay, (realisedByDay.get(exitDay) || 0) + pnl);
        if (reason === 'liquidation') {
            warnings.add('A position was liquidated in this backtest (estimated isolated-margin liquidation price, 0.5% maintenance margin); its loss was capped at the margin posted. Venue liquidation tiers and funding are not modelled.');
        }
        return {
            direction: pos.side,
            entryBar: pos.entryBar,
            exitBar,
            entryTime: pos.entryTime,
            exitTime,
            entryPrice: round(pos.entryPrice, 10),
            exitPrice: round(exitPrice, 10),
            size: round(pos.size, 10),
            notional: round(pos.notional, 2),
            margin: round(pos.margin, 2),
            leverage: pos.leverage,
            sl: pos.sl == null ? null : round(pos.sl, 10),
            tp: pos.tp == null ? null : round(pos.tp, 10),
            liquidationPrice: pos.liquidationPrice == null ? null : round(pos.liquidationPrice, 10),
            pnl: round(pnl, 2),
            pnlPct: pos.notional > 0 ? round((pnl / pos.notional) * 100, 2) : 0,
            rMultiple: pos.initialRisk > 0 ? round(pnl / pos.initialRisk, 2) : null,
            fees: round(fees, 2),
            closeReason: reason,
            ambiguousExit: Boolean(meta.ambiguous),
            gapExit: Boolean(meta.gap),
            holdBars: Math.max(0, exitBar - pos.entryBar),
        };
    }

    for (let i = prepared.startIndex; i <= lastIndex; i += 1) {
        if (hooks.isCancelled?.()) throw new Error('Backtest cancelled.');
        // Yield to the event loop every few hundred bars. The simulation is
        // CPU-bound, so without this a long run freezes every other request
        // (and the scanner/bots) for the whole run.
        if ((i - prepared.startIndex) % 250 === 0) {
            if (Date.now() - startedAt > RUN_TIMEOUT_MS) {
                throw new Error('Backtest timed out. Try a shorter range or a higher timeframe.');
            }
            await new Promise((resolve) => setImmediate(resolve));
        }

        const bar = candles[i];
        const closeTime = bar.time + primaryMs;
        ensureDay(closeTime);

        if (position) {
            let exit = null;
            const timeExit = position.timeExitBars > 0 && (i - position.entryBar) >= position.timeExitBars;
            if (timeExit) {
                exit = { price: bar.open, reason: 'time-exit' };
            } else if (!(skipEntryCandleStops && position.entryBar === i)) {
                exit = checkProtection(position, bar, { bothPolicy });
            }
            let exitPrice = exit?.price;
            let reason = exit?.reason;

            if (!reason) {
                const ind = buildIndicatorsAt(prepared, i, ctx);
                if (ind) {
                    ind.tradeDir = position.side === 'LONG' ? 'bullish' : 'bearish';
                    ind._logMsgs = [];
                    if (exitConditions.length && evaluateConditionBlocks(exitConditions, ind)) {
                        exitPrice = bar.close;
                        reason = 'exit-conditions';
                    }
                    ind._logMsgs = [];
                    if (!reason) {
                        const exitAction = findExitAction(ifBlocks, ind, ind.tradeDir);
                        if (exitAction) {
                            exitPrice = bar.close;
                            reason = 'exit-action';
                        }
                    }
                    ind._logMsgs = [];
                }
            }

            if (reason) {
                if (trades.length < MAX_TRADES) {
                    trades.push(closePosition(position, exitPrice, bar.time, i, reason, {
                        ambiguous: exit?.ambiguous,
                        gap: exit?.gap,
                    }));
                } else {
                    // Still update equity, just stop growing the persisted log.
                    closePosition(position, exitPrice, bar.time, i, reason, {
                        ambiguous: exit?.ambiguous,
                        gap: exit?.gap,
                    });
                }
                position = null;
                closedThisBar = true;
            }
        } else if (i < lastIndex) {
            const next = candles[i + 1];
            ensureDay(next.time);
            const canEnter = equity > 0
                && daily.trades < maxTradesPerDay
                && withinHours(next.time);

            if (canEnter) {
                const ind = buildIndicatorsAt(prepared, i, ctx);
                if (ind) {
                    ind._logMsgs = [];
                    ind._pendingSignal = null;
                    ind.externalSignals = [];
                    const matched = findMatchingIfBranch(ifBlocks, ind, {
                        filters,
                        depth: 1,
                        parentTradeDir: 'bullish',
                    });
                    if (matched) {
                        const actions = matched.ifBlock.actions || [];
                        const entryBlock = getEntryBlock(actions);
                        const alertOnly = actions.some((b) => b.type === 'ALERT_ONLY');
                        if (alertOnly) alertSignals += 1;
                        if (entryBlock && !alertOnly && getEntryDirection(entryBlock)) {
                            const entryDir = getEntryDirection(entryBlock);
                            const side = entryDir === 'bearish' ? 'Sell' : 'Buy';
                            const direction = entryDir === 'bearish' ? 'SHORT' : 'LONG';
                            const leverage = getEntryLeverage(entryBlock);
                            const branchInd = matched.frame || ind;
                            const spreadEntry = isForex && halfSpread > 0 ? (direction === 'LONG' ? halfSpread : -halfSpread) : 0;
                            const entryPrice = applyEntrySlippage(next.open + spreadEntry, direction, slippageRate);
                            // BOT-30: the entry's own ATR period (atrPeriod), not whichever was precomputed last.
                            const atr = resolveEntryAtr(actions, branchInd) || Number(branchInd.atr) || Number(ind.atr) || 0;

                            let sl = null;
                            let tp = null;
                            let qty = 0;
                            if (entryBlock.type === 'ENTER_POSITION') {
                                qty = sizePosition({ equity, entryPrice, sl: null, actions, riskPct, atr, fx });
                                if (isForex) {
                                    ({ sl, tp } = forexMath.resolveForexProtection({
                                        side, price: entryPrice, atr, entryBlock, units: qty, quoteToAccountRate: fxRate,
                                    }));
                                } else {
                                    ({ sl, tp } = resolveProtection(side, entryPrice, atr, actions, null, qty));
                                }
                            } else if (!isForex) {
                                ({ sl, tp } = resolveProtection(side, entryPrice, atr, actions, null));
                                qty = sizePosition({ equity, entryPrice, sl, actions, riskPct });
                            }

                            // VERIFY-C8: mirror the live protection assertion —
                            // an ATR stop/target that cannot resolve (flat
                            // market), a leveraged entry with no stop, or a
                            // wrong-side level rejects the entry with a
                            // warning instead of opening unprotected.
                            let protectionOk = qty > 0;
                            if (protectionOk) {
                                try {
                                    if (isForex) {
                                        assertForexProtectionPlan({ entryBlock, atr, protection: { sl, tp }, side, entryPrice });
                                    } else {
                                        ({ sl, tp } = assertProtectionPlan({
                                            side, price: entryPrice, atr, actions, signal: null, qty,
                                            leverage, venue: 'crypto',
                                        }));
                                    }
                                } catch (err) {
                                    protectionOk = false;
                                    warnings.add(`An entry was skipped in this backtest: ${err.message}`);
                                }
                            }

                            if (protectionOk) {
                                position = openPosition({
                                    side: direction,
                                    entryPrice,
                                    entryTime: next.time,
                                    entryBar: i + 1,
                                    sl,
                                    tp,
                                    qty,
                                    leverage: isForex ? fxLeverage : leverage,
                                    timeExitBars: Math.max(0, Math.round(Number(entryBlock.params?.timeExitBars) || 0)),
                                });
                                daily.trades += 1;
                            }
                        }
                    }
                    ind._logMsgs = [];
                }
            }
        }

        const activePosition = position && i >= position.entryBar;
        const unrealised = activePosition
            ? (bar.close - position.entryPrice) * position.size * (position.side === 'LONG' ? 1 : -1) * (isForex ? fxRate : 1) - position.entryFee
            : 0;
        let mark = equity + unrealised;

        // VERIFY-C7: drawdown guards with live semantics, evaluated on bar
        // closes (live evaluates every scan). Max drawdown: peak realised
        // equity vs realised + open LOSS only (open profit never offsets).
        // Daily: today's realised (PKT close day) + full unrealised. Either
        // breach stops the run like live stops the bot — the open position is
        // closed at this bar's close for accounting and no further entries
        // are taken (previously daily only blocked the rest of that day and
        // max drawdown was ignored entirely).
        peakRealisedEquity = Math.max(peakRealisedEquity, equity);
        let guardStop = null;
        if (maxDrawdownLimit > 0) {
            const drawdownNow = peakRealisedEquity - (equity + Math.min(0, unrealised));
            if (drawdownNow >= maxDrawdownLimit) {
                guardStop = {
                    reason: 'max-drawdown',
                    warning: `Max drawdown limit hit ($${drawdownNow.toFixed(2)} / $${maxDrawdownLimit}); the run stopped here, matching the live bot stopping. Later bars were not traded.`,
                };
            }
        }
        if (!guardStop && drawdownLimit > 0) {
            const todayPnl = (realisedByDay.get(pktDayKey(closeTime)) || 0) + unrealised;
            if (todayPnl < 0 && Math.abs(todayPnl) >= drawdownLimit) {
                guardStop = {
                    reason: 'daily-drawdown',
                    warning: `Daily drawdown limit hit on ${pktDayKey(closeTime)} (-$${Math.abs(todayPnl).toFixed(2)} / $${drawdownLimit}, realised + open PnL); the run stopped here, matching the live bot stopping. Later bars were not traded.`,
                };
            }
        }
        if (guardStop) {
            stoppedReason = guardStop.reason;
            warnings.add(guardStop.warning);
            if (position && i >= position.entryBar) {
                if (trades.length < MAX_TRADES) {
                    trades.push(closePosition(position, bar.close, bar.time, i, guardStop.reason));
                } else {
                    closePosition(position, bar.close, bar.time, i, guardStop.reason);
                }
                closedThisBar = true;
            }
            // A position decided on this bar but filling next bar never fills.
            position = null;
            mark = equity;
        }

        peak = Math.max(peak, mark);
        const dd = peak > 0 ? ((peak - mark) / peak) * 100 : 0;
        maxDD = Math.max(maxDD, dd);
        lastDD = dd;
        if (i % sampleEvery === 0 || closedThisBar || i === lastIndex || guardStop) {
            pushPoint(closeTime, mark, dd);
        }
        closedThisBar = false;
        if (guardStop) break;

        if (hooks.onProgress && (i - prepared.startIndex) % 200 === 0) {
            hooks.onProgress((i - prepared.startIndex) / Math.max(1, lastIndex - prepared.startIndex));
        }
    }

    // Close any position still open at the end of the data.
    if (position) {
        const lastBar = candles[lastIndex];
        if (trades.length < MAX_TRADES) {
            trades.push(closePosition(position, lastBar.close, lastBar.time, lastIndex, 'end'));
        } else {
            closePosition(position, lastBar.close, lastBar.time, lastIndex, 'end');
        }
        position = null;
    }

    if (!equityCurve.length) {
        equityCurve.push({ t: candles[prepared.startIndex].time, e: round(startBalance, 2) });
        drawdownCurve.push({ t: candles[prepared.startIndex].time, d: 0 });
    }
    const lastPoint = equityCurve[equityCurve.length - 1];
    if (!stoppedReason && lastPoint.t !== candles[lastIndex].time + primaryMs) {
        equityCurve.push({ t: candles[lastIndex].time + primaryMs, e: round(equity, 2) });
        drawdownCurve.push({ t: candles[lastIndex].time + primaryMs, d: round(lastDD, 2) });
    }

    const wins = trades.filter((t) => t.pnl > 0);
    const losses = trades.filter((t) => t.pnl < 0);
    const grossProfit = wins.reduce((sum, t) => sum + t.pnl, 0);
    const grossLoss = Math.abs(losses.reduce((sum, t) => sum + t.pnl, 0));
    const totalFees = trades.reduce((sum, t) => sum + (t.fees || 0), 0);
    const rTrades = trades.filter((t) => t.rMultiple != null);
    const avgR = rTrades.length ? rTrades.reduce((sum, t) => sum + t.rMultiple, 0) / rTrades.length : null;
    const bestTrade = trades.length ? trades.reduce((a, b) => (b.pnl > a.pnl ? b : a)) : null;
    const worstTrade = trades.length ? trades.reduce((a, b) => (b.pnl < a.pnl ? b : a)) : null;
    const netPnl = equity - startBalance;
    const stopTrades = trades.filter((t) => t.sl != null && t.entryPrice > 0);
    const targetTrades = trades.filter((t) => t.tp != null && t.entryPrice > 0);
    const stopPcts = stopTrades.map((t) => (Math.abs(t.entryPrice - t.sl) / t.entryPrice) * 100);
    const targetPcts = targetTrades.map((t) => (Math.abs(t.tp - t.entryPrice) / t.entryPrice) * 100);
    const avgStopDistancePct = stopPcts.length ? stopPcts.reduce((a, b) => a + b, 0) / stopPcts.length : null;
    const minStopDistancePct = stopPcts.length ? Math.min(...stopPcts) : null;
    const avgTargetDistancePct = targetPcts.length ? targetPcts.reduce((a, b) => a + b, 0) / targetPcts.length : null;
    const entryBarExits = trades.filter((t) => t.entryBar === t.exitBar).length;
    const entryBarStops = trades.filter((t) => t.entryBar === t.exitBar && t.closeReason === 'sl').length;
    const entryBarTargets = trades.filter((t) => t.entryBar === t.exitBar && t.closeReason === 'tp').length;
    const ambiguousExits = trades.filter((t) => t.ambiguousExit).length;
    const gapExits = trades.filter((t) => t.gapExit).length;

    if (!trades.length) {
        warnings.add('No trades were triggered. Try a longer range, a different symbol, or a different timeframe.');
    } else if (entryBarStops > 0) {
        const avg = avgStopDistancePct == null ? '—' : `${avgStopDistancePct.toFixed(2)}%`;
        warnings.add(`${entryBarStops} of ${trades.length} trades stopped on their entry candle. The average stop is ${avg} from entry. This is valid intrabar behaviour: a stop inside one candle's range will trigger. Reduce position size/leverage or widen the stop if that is not intended.`);
    } else if (avgStopDistancePct != null && avgStopDistancePct < 0.15) {
        warnings.add(`The average stop distance is only ${avgStopDistancePct.toFixed(2)}% of price. Check the stop PnL against the position size and leverage; very tight stops often trigger within one candle.`);
    }
    if (ambiguousExits > 0) {
        const policyLabel = bothPolicy === 'best' ? 'target' : bothPolicy === 'nearest' ? 'nearer level' : 'stop';
        warnings.add(`${ambiguousExits} exit(s) touched both SL and TP inside the same candle; the engine assumed the ${policyLabel} filled first. Use a lower timeframe for exact intrabar ordering.`);
    }
    if (skipEntryCandleStops) {
        warnings.add('SL/TP checks are skipped on the entry candle (optimistic). Turn off "Skip entry-candle stops" for realistic intrabar protection.');
    }
    if (alertSignals > 0) {
        warnings.add(`${alertSignals} alert-only signal(s) fired in this range; alert-only branches never open positions, so they produce no trades here (live they record alerts).`);
    }

    return {
        stats: {
            startBalance: round(startBalance, 2),
            endBalance: round(equity, 2),
            netPnl: round(netPnl, 2),
            returnPct: round((netPnl / startBalance) * 100, 2),
            totalTrades: trades.length,
            wins: wins.length,
            losses: losses.length,
            winRate: trades.length ? round((wins.length / trades.length) * 100, 2) : 0,
            profitFactor: grossLoss > 0 ? round(grossProfit / grossLoss, 2) : null,
            avgR: avgR == null ? null : round(avgR, 2),
            maxDrawdownPct: round(maxDD, 2),
            avgTradePnl: trades.length ? round(netPnl / trades.length, 2) : 0,
            avgWin: wins.length ? round(grossProfit / wins.length, 2) : 0,
            avgLoss: losses.length ? round(grossLoss / losses.length, 2) : 0,
            bestTrade: bestTrade ? round(bestTrade.pnl, 2) : null,
            worstTrade: worstTrade ? round(worstTrade.pnl, 2) : null,
            longTrades: trades.filter((t) => t.direction === 'LONG').length,
            shortTrades: trades.filter((t) => t.direction === 'SHORT').length,
            totalFees: round(totalFees, 2),
            avgHoldBars: trades.length ? round(trades.reduce((sum, t) => sum + t.holdBars, 0) / trades.length, 1) : 0,
            avgStopDistancePct: avgStopDistancePct == null ? null : round(avgStopDistancePct, 3),
            minStopDistancePct: minStopDistancePct == null ? null : round(minStopDistancePct, 3),
            avgTargetDistancePct: avgTargetDistancePct == null ? null : round(avgTargetDistancePct, 3),
            entryBarExits,
            entryBarStops,
            entryBarTargets,
            ambiguousExits,
            gapExits,
            liquidations: trades.filter((t) => t.closeReason === 'liquidation').length,
            alertSignals,
        },
        trades,
        equityCurve,
        drawdownCurve,
        warnings: [...warnings],
        stoppedReason,
        candleCount: Math.max(0, lastIndex - prepared.startIndex + 1),
    };
}

// ── Job orchestration ─────────────────────────────────────────

async function executeRun(runId, strategy, config) {
    const job = jobs.get(runId);
    const prepTicker = setInterval(() => {
        if (!job) return;
        job.progress = Math.min(12, (job.progress || 0) + 1);
    }, 800);
    try {
        const prepared = await prepareData(strategy, config);
        clearInterval(prepTicker);
        if (job) {
            job.progress = 15;
            job.message = `Simulating ${prepared.candleCount.toLocaleString('en-US')} ${prepared.primaryTf} candles…`;
        }
        const result = await simulate(prepared, strategy, config, {
            isCancelled: () => job?.cancelled === true,
            onProgress: (fraction) => {
                if (!job) return;
                job.progress = Math.min(98, 15 + Math.round(fraction * 83));
            },
        });
        if (job?.cancelled) throw new Error('Backtest cancelled.');
        await StrategyBacktest.updateOne({ _id: runId }, {
            $set: {
                status: 'complete',
                progress: 100,
                message: 'Complete',
                dateFrom: new Date(prepared.requestedFrom),
                dateTo: new Date(prepared.effectiveTo),
                stats: result.stats,
                equityCurve: result.equityCurve,
                drawdownCurve: result.drawdownCurve,
                trades: result.trades.slice(0, MAX_TRADES),
                warnings: result.warnings,
                candleCount: result.candleCount,
                truncated: prepared.truncated,
                stoppedReason: result.stoppedReason,
                completedAt: new Date(),
            },
        });
    } catch (error) {
        const message = String(error?.message || 'Backtest failed.');
        try {
            await StrategyBacktest.updateOne({ _id: runId }, {
                $set: {
                    status: 'error',
                    error: message,
                    message,
                    completedAt: new Date(),
                },
            });
        } catch { /* the run was deleted while it was executing */ }
    } finally {
        clearInterval(prepTicker);
        jobs.delete(runId);
    }
}

function drainRunQueue() {
    while (activeRuns < MAX_CONCURRENT_RUNS && runQueue.length) {
        const item = runQueue.shift();
        const job = jobs.get(item.runId);
        if (!job) continue;
        if (job.cancelled) {
            jobs.delete(item.runId);
            StrategyBacktest.updateOne({ _id: item.runId }, {
                $set: { status: 'error', error: 'Backtest cancelled.', message: 'Cancelled', completedAt: new Date() },
            }).catch(() => {});
            continue;
        }
        job.message = 'Fetching historical candles…';
        activeRuns += 1;
        setImmediate(() => {
            executeRun(item.runId, item.strategy, item.config)
                .catch(() => {})
                .finally(() => { activeRuns -= 1; drainRunQueue(); });
        });
    }
}

function startRun(runId, strategy, config) {
    jobs.set(runId, {
        runId,
        userId: strategy.userId,
        progress: 0,
        message: activeRuns >= MAX_CONCURRENT_RUNS ? 'Queued — waiting for a free backtest slot.' : 'Fetching historical candles…',
        cancelled: false,
        startedAt: Date.now(),
    });
    // Fire-and-forget; the route returns immediately and the UI polls progress.
    runQueue.push({ runId, strategy, config });
    drainRunQueue();
}

function getJob(runId) {
    return jobs.get(String(runId)) || null;
}

function isUserRunning(userId) {
    for (const job of jobs.values()) {
        if (job.userId === userId && !job.cancelled) return job;
    }
    return null;
}

function cancelRun(runId) {
    const job = jobs.get(String(runId));
    if (job) job.cancelled = true;
}

module.exports = {
    prepareData,
    simulate,
    startRun,
    getJob,
    isUserRunning,
    cancelRun,
    fetchKlinesRange,
    buildIndicatorSnapshot,
    buildTrendSeries,
    buildLegacyTrendSeries,
    warmupBarsFor,
    snapshotWindowFor,
    normalizeTf,
    TF_MS,
    DEFAULT_PRIMARY_BARS,
    checkProtection,
};
