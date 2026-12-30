'use strict';

// Backtest + Grid-pick suggestions for the Spot Grid bot.
//
// The simulator mirrors Altrady's grid backtester:
//   - arithmetic grid levels are rounded to the market tick and spaced over N intervals;
//   - one equal base quantity per order, sized from the investment and the levels below price;
//   - upper levels start as a market buy (initial position) and rest as sells;
//   - a candle fills a resting buy when min(open,close) trades at/below its level, and a
//     resting sell when max(open,close) trades at/above its level (limit price fills);
//   - after a fill the opposite side is armed one grid step away, effective next candle;
//   - fees are charged on every fill, PnL = initial-position profit + grid profit + floating.
//
// The same pure simulator drives the preset cards, Grid picks and the "Run Backtest" modal,
// so a card and the modal opened on the same period always show the same numbers.

const binanceApi = require('./binance');
const sg = require('./spotGrid');

const num = (v, f = 0) => { const n = Number(v); return Number.isFinite(n) ? n : f; };
const r8 = (v) => Number(Number(v).toFixed(8));
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);

const INTERVAL_5M = '5m';
const INTERVAL_1M = '1m';
function intervalForDays(days) { return num(days, 14) <= 7 ? INTERVAL_1M : INTERVAL_5M; }
function barsPerDay(interval) { return interval === INTERVAL_1M ? 1440 : 288; }
function intervalMinutes(interval) { return interval === INTERVAL_1M ? 1 : 5; }
function intervalMs(interval) { return intervalMinutes(interval) * 60000; }

// ── Candle feeds ─────────────────────────────────────────────────────────────
const _klineCache = new Map();
const _lookCache = new Map();
const _filterCache = new Map();
function cacheKlines(key, rows) {
    _klineCache.set(key, { at: Date.now(), rows });
    if (_klineCache.size > 300) { const cut = Date.now() - 10 * 60000; for (const [k, v] of _klineCache) if (v.at < cut) _klineCache.delete(k); }
    return rows;
}
function mapKline(k) { return { t: Number(k[0]), o: num(k[1]), h: num(k[2]), l: num(k[3]), c: num(k[4]), v: num(k[5]) }; }

// Single request (used by the /spot/klines API for the detail mini-chart).
async function fetchSpotKlines(symbol, interval = '1h', limit = 168) {
    const sym = String(symbol || '').toUpperCase();
    if (!/^[A-Z0-9]{5,20}$/.test(sym)) throw new Error('Choose a valid spot pair like SOLUSDT.');
    const lim = clamp(Math.round(limit), 2, 1000);
    const key = `spot:${sym}:${interval}:${lim}`;
    const hit = _klineCache.get(key);
    if (hit && Date.now() - hit.at < 120000) return hit.rows;
    const raw = await binanceApi.publicRequest({ market: 'spot', path: '/api/v3/klines', params: { symbol: sym, interval, limit: lim } });
    if (!Array.isArray(raw) || !raw.length) throw new Error(`No spot candles returned for ${sym}.`);
    return cacheKlines(key, raw.map(mapKline));
}

// Paged public candles covering roughly the last `days` days at the chosen resolution.
async function fetchBacktestCandles(symbol, days = 14, interval) {
    const sym = String(symbol || '').toUpperCase();
    if (!/^[A-Z0-9]{5,20}$/.test(sym)) throw new Error('Choose a valid spot pair like SOLUSDT.');
    const d = Math.round(clamp(num(days, 14), 1, 30));
    const itv = interval === INTERVAL_1M ? INTERVAL_1M : INTERVAL_5M;
    const need = d * barsPerDay(itv);
    const key = `${sym}:${itv}:${need}`;
    const hit = _klineCache.get(key);
    if (hit && Date.now() - hit.at < 120000) return hit.rows;
    const step = intervalMs(itv);
    const lastOpen = Math.floor(Date.now() / step) * step;
    const pages = Math.ceil(need / 1000);
    const requests = [];
    for (let p = 0; p < pages; p += 1) {
        const endTime = lastOpen + step - p * 1000 * step;
        requests.push(binanceApi.publicRequest({ market: 'spot', path: '/api/v3/klines', params: { symbol: sym, interval: itv, limit: 1000, endTime } }).catch(() => []));
    }
    const chunks = await Promise.all(requests);
    const byTime = new Map();
    for (const raw of chunks) { if (Array.isArray(raw)) for (const k of raw) { const row = mapKline(k); byTime.set(row.t, row); } }
    // Keep only closed candles (drop the still-forming candle at the current bucket).
    const rows = [...byTime.values()].filter((x) => x.t + step <= Date.now()).sort((a, b) => a.t - b.t).slice(-need);
    if (!rows.length) throw new Error(`No spot candles returned for ${sym}.`);
    if (rows.length < need - 5) throw new Error(`Incomplete candle history returned for ${sym}.`);
    return cacheKlines(key, rows);
}

// Altrady fits its range on 2x the horizon in hourly candles ending when the
// backtest window STARTS (not at the current time). So a 14d backtest uses the
// 28 days before its 14d test window; a 30d backtest uses the 60 days before.
async function fetchLookbackHourly(symbol, days = 14, anchor = 'prior') {
    const sym = String(symbol || '').toUpperCase();
    const d = Math.round(clamp(num(days, 14), 1, 30));
    const need = d * 48;
    const step = 3600000;
    const anchorMs = anchor === 'now' ? Math.floor(Date.now() / step) * step : Math.floor((Date.now() - d * 24 * 3600000) / step) * step;
    const key = `look:${anchor}:${sym}:${need}:${anchorMs}`;
    const hit = _lookCache.get(key);
    if (hit && Date.now() - hit.at < 120000) return hit.rows;
    const pages = Math.ceil(need / 1000);
    const requests = [];
    for (let p = 0; p < pages; p += 1) {
        const endTime = anchorMs + step - 1 - p * 1000 * step;
        requests.push(binanceApi.publicRequest({ market: 'spot', path: '/api/v3/klines', params: { symbol: sym, interval: '1h', limit: 1000, endTime } }).catch(() => []));
    }
    const chunks = await Promise.all(requests);
    const byTime = new Map();
    for (const raw of chunks) { if (Array.isArray(raw)) for (const k of raw) { const row = mapKline(k); byTime.set(row.t, row); } }
    const rows = [...byTime.values()].sort((a, b) => a.t - b.t).slice(-need);
    if (rows.length < need - 5) throw new Error(`Not enough hourly history returned for ${sym}.`);
    _lookCache.set(key, { at: Date.now(), rows });
    if (_lookCache.size > 80) { const cut = Date.now() - 10 * 60000; for (const [k, v] of _lookCache) if (v.at < cut) _lookCache.delete(k); }
    return rows;
}

async function filtersFor(symbol) {
    const sym = String(symbol || '').toUpperCase();
    const hit = _filterCache.get(sym);
    if (hit && Date.now() - hit.at < 10 * 60000) return hit.value;
    try {
        const f = await binanceApi.getExchangeFilters(sym, false, 'spot');
        const value = { tickSize: num(f.tickSize, niceTick(1)) || niceTick(1), lotSize: num(f.stepSize, 0.001) || 0.001, minQty: num(f.minQty, 0), minNotional: num(f.minNotional, 0) };
        _filterCache.set(sym, { at: Date.now(), value });
        return value;
    } catch (_) {
        return { tickSize: niceTick(1), lotSize: 0.00001 };
    }
}

async function spotPrice(symbol) {
    try {
        const data = await binanceApi.publicRequest({ market: 'spot', path: '/api/v3/ticker/price', params: { symbol: String(symbol || '').toUpperCase() } });
        const p = num(data?.price, 0); if (p > 0) return p;
    } catch (_) {}
    const rows = await fetchSpotKlines(symbol, '1h', 2);
    return rows[rows.length - 1].c;
}

// ── Market math ──────────────────────────────────────────────────────────────
function decimalsOf(step) {
    const s = Number(step); if (!(s > 0)) return 8;
    if (s >= 1) return 0;
    return clamp(Math.ceil(-Math.log10(s) - 1e-9), 0, 12);
}
function roundToTick(v, tick) {
    const t = num(tick, 0); if (!(t > 0)) return Number(Number(v).toPrecision(12));
    const d = decimalsOf(t);
    return Number((Math.round(v / t) * t).toFixed(d));
}
function roundToStep(v, step) {
    const s = num(step, 0); if (!(s > 0)) return Number(v);
    const d = decimalsOf(s);
    return Number((Math.round(v / s) * s).toFixed(d));
}
function floorToStep(v, step) {
    const s = num(step, 0); if (!(s > 0)) return Number(v);
    const d = decimalsOf(s);
    return Number((Math.floor(v / s + 1e-12) * s).toFixed(d));
}
function niceTick(price) {
    const p = num(price, 1);
    if (p >= 10000) return 0.1; if (p >= 100) return 0.01; if (p >= 1) return 0.0001; if (p >= 0.1) return 0.00001; if (p >= 0.01) return 0.000001; return Math.pow(10, Math.floor(Math.log10(Math.max(p, 1e-12))) - 4);
}

function stdDev(a) { const m = mean(a); if (!a.length) return 0; return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / a.length); }
function trueRangeSeries(candles) {
    const tr = [];
    for (let i = 1; i < candles.length; i += 1) {
        const c = candles[i]; const p = candles[i - 1];
        tr.push(Math.max(c.h - c.l, Math.abs(c.h - p.c), Math.abs(c.l - p.c)));
    }
    return tr;
}
function atrWilder(candles, period = 14) {
    const tr = trueRangeSeries(candles); if (tr.length < period) return 0;
    let a = mean(tr.slice(0, period));
    for (let i = period; i < tr.length; i += 1) a = (a * (period - 1) + tr[i]) / period;
    return a;
}
function maxAtrWilder(candles, period = 14) {
    const tr = trueRangeSeries(candles); if (tr.length < period) return 0;
    let a = mean(tr.slice(0, period)); let mx = a;
    for (let i = period; i < tr.length; i += 1) { a = (a * (period - 1) + tr[i]) / period; if (a > mx) mx = a; }
    return mx;
}
function aggregate4h(hourly) {
    const out = []; let cur = null;
    for (const c of hourly) {
        const b = Math.floor(c.t / (4 * 3600000));
        if (!cur || cur.b !== b) { cur = { b, o: c.o, h: c.h, l: c.l, c: c.c }; out.push(cur); }
        else { cur.h = Math.max(cur.h, c.h); cur.l = Math.min(cur.l, c.l); cur.c = c.c; }
    }
    return out;
}
function atrSimple(candles, period = 14) {
    const tr = trueRangeSeries(candles); if (!tr.length) return 0;
    return mean(tr.slice(-Math.min(period, tr.length)));
}

// Altrady-style boundaries fitted on the 2x-horizon hourly lookback:
//  - ATR Based: last close +/- 0.295 * max(ATR14 hourly) * sqrt(horizon hours)
//  - Bollinger Bands: last SMA20 +/- 0.675 * price * hourly return sigma * sqrt(horizon hours)
//  - Range-exit buffer: 1.5 * ATR14 on 4h candles
function computeBoundaries(lookback, days, opts = {}) {
    const d = Math.round(clamp(num(days, 14), 1, 30));
    const H = d * 24;
    const closes = lookback.map((c) => c.c);
    // Forex presets centre their ladder on the live price (the old lookback
    // close can be a percent away after a trend, leaving a tight FX range
    // unusable). Crypto omits centerPrice and keeps the lookback close.
    const centerOverride = num(opts.centerPrice, 0) > 0 ? num(opts.centerPrice) : 0;
    const price = centerOverride || closes[closes.length - 1];
    const sma20 = mean(closes.slice(-20));
    const rets = [];
    for (let i = 1; i < closes.length; i += 1) rets.push(closes[i] / closes[i - 1] - 1);
    const sigma = stdDev(rets); const sqrtH = Math.sqrt(H);
    // Half-range floors/caps are fractions of price. Crypto uses the fitted
    // crypto defaults; forex passes its own much tighter volatility bounds.
    const bbMinPct = num(opts.bbMinHalfPct, 0.015);
    const bbMaxPct = num(opts.bbMaxHalfPct, 0.75);
    const atrMinPct = num(opts.atrMinHalfPct, 0.015);
    const atrMaxPct = num(opts.atrMaxHalfPct, 0.9);
    // Fitted multiplier by horizon (Altrady's widths sit near 0.72 / 0.675 / 0.64 sigma).
    const bbMult = d <= 7 ? 0.72 : d <= 14 ? 0.675 : 0.64;
    let bbHalf = bbMult * price * sigma * sqrtH;
    if (!(bbHalf > 0)) bbHalf = price * 0.05;
    bbHalf = clamp(bbHalf, price * bbMinPct, price * bbMaxPct);
    const atrMult = d <= 7 ? 0.278 : d <= 14 ? 0.296 : 0.304;
    let atrHalf = atrMult * maxAtrWilder(lookback, 14) * sqrtH;
    if (!(atrHalf > 0)) atrHalf = price * 0.05;
    atrHalf = clamp(atrHalf, price * atrMinPct, price * atrMaxPct);
    const bbCenter = centerOverride ? price : (sma20 > 0 ? sma20 : price);
    const bbLower = Math.max(price * 1e-6, bbCenter - bbHalf);
    const bbUpper = bbCenter + bbHalf;
    const atrLower = Math.max(price * 1e-6, price - atrHalf);
    const atrUpper = price + atrHalf;
    const h4 = aggregate4h(lookback);
    const marginRaw = 1.5 * atrSimple(h4, 14);
    const exitMargin = marginRaw > 0 ? marginRaw : atrHalf * 0.12;
    const highs = lookback.map((c) => c.h); const lows = lookback.map((c) => c.l);
    return {
        price, sma20: bbCenter, sigma, atrHalf, bbHalf, exitMargin,
        bollingerBands: { lower: bbLower, upper: bbUpper },
        atrBased: { lower: atrLower, upper: atrUpper },
        recentHighLow: { lower: Math.min(...lows), upper: Math.max(...highs) },
    };
}

function computeLevels({ lowerPrice, upperPrice, gridCount, gridMode, tickSize }) {
    const lower = num(lowerPrice, 0); const upper = num(upperPrice, 0); const n = Math.round(num(gridCount, 15));
    if (!(lower > 0) || !(upper > lower)) throw new Error('Grid range is invalid: lower price must be positive and below upper price.');
    if (!(n >= 2 && n <= 100)) throw new Error('Grid quantity must be between 2 and 100.');
    const tick = num(tickSize, 0) > 0 ? num(tickSize, 0) : niceTick((lower + upper) / 2);
    const out = [];
    if (gridMode === 'geometric') {
        const ratio = Math.pow(upper / lower, 1 / n);
        for (let i = 0; i <= n; i += 1) out.push(roundToTick(lower * Math.pow(ratio, i), tick));
    } else {
        const stepRaw = (upper - lower) / n;
        const step = Math.max(tick, roundToTick(stepRaw, tick));
        const base = roundToTick(lower, tick);
        for (let i = 0; i <= n; i += 1) out.push(roundToTick(base + i * step, tick));
    }
    // Guarantee strictly increasing, usable levels even on extreme micro-price assets.
    for (let i = 1; i < out.length; i += 1) if (!(out[i] > out[i - 1])) out[i] = out[i - 1] + tick;
    out[0] = roundToTick(lower, tick);
    return out;
}

function slotSpec(levels, entryPrice, gridMode) {
    const N = levels.length;
    let near;
    if (gridMode === 'geometric' && levels[0] > 0) near = Math.round(Math.log(entryPrice / levels[0]) / Math.log(levels[1] / levels[0]));
    else { const step = levels[1] - levels[0]; near = step > 0 ? Math.round((entryPrice - levels[0]) / step) : 0; }
    const g = clamp(near - 1, 0, Math.max(0, N - 3));
    const total = Math.max(0, N - 2);
    const out = [];
    for (let s = 0; s < total; s += 1) {
        const a = s < g ? s : s + 1;
        if (!(a + 1 < N)) break;
        const bp = levels[a]; const sp = levels[a + 1];
        out.push({ s, a, bp, sp, upper: bp >= entryPrice });
    }
    return out;
}

function sizeOrderQty({ levels, entryPrice, gridCount, feeRate, investment, lotSize }) {
    const specs = slotSpec(levels, entryPrice, 'arithmetic');
    let lowerSum = 0; let upperCount = 0;
    for (const sp of specs) { if (sp.upper) upperCount += 1; else lowerSum += sp.bp; }
    const ff = Math.min(Math.round(num(gridCount, 15)) * num(feeRate, 0.001) * 2, 0.25);
    const raw = num(investment, 1000) / Math.max(1e-12, lowerSum + entryPrice * (upperCount + ff));
    const lot = num(lotSize, 0) > 0 ? num(lotSize, 0) : 0.001;
    const q = roundToStep(raw, lot);
    if (q > 0) return q;
    const fallback = floorToStep(raw, lot);
    return fallback > 0 ? fallback : raw;
}

// Effective percentage step shown in the UI (both fees subtracted).
function profitPerStepAfterFeesPct({ lowerPrice, upperPrice, gridCount, gridMode, feeRate = 0.001 }) {
    const lower = num(lowerPrice, 0); const upper = num(upperPrice, 0); const n = Math.max(2, Math.round(num(gridCount, 15)));
    if (!(lower > 0) || !(upper > lower)) return 0;
    let gross;
    if (gridMode === 'geometric') gross = (Math.pow(upper / lower, 1 / n) - 1) * 100;
    else gross = (((upper - lower) / n) / ((upper + lower) / 2)) * 100;
    return Math.max(0, gross - num(feeRate, 0.001) * 200);
}

// ── Altrady-style grid simulator ─────────────────────────────────────────────
function runBacktest(candlesIn, cfgIn) {
    if (!Array.isArray(candlesIn) || candlesIn.length < 2) throw new Error('Not enough candles for a backtest.');
    const cfg = { ...cfgIn };
    const investment = Math.max(1, num(cfg.investmentAmount, 1000));
    const feeRate = clamp(num(cfg.feeRate, 0.001), 0, 0.05);
    const gridCount = Math.round(clamp(num(cfg.gridCount, 15), 2, 100));
    const gridMode = cfg.gridMode === 'geometric' ? 'geometric' : 'arithmetic';
    const tickSize = num(cfg.tickSize, 0) > 0 ? num(cfg.tickSize, 0) : niceTick((num(cfg.lowerPrice, 0) + num(cfg.upperPrice, 0)) / 2);
    const lotSize = num(cfg.lotSize, 0) > 0 ? num(cfg.lotSize, 0) : 0.001;
    const levels = computeLevels({ lowerPrice: cfg.lowerPrice, upperPrice: cfg.upperPrice, gridCount, gridMode, tickSize });
    const loR = levels[0]; const hiR = levels[levels.length - 1];
    const startIdx = candlesIn.findIndex((c) => c.c > loR && c.c < hiR);
    const last = candlesIn[candlesIn.length - 1];
    const flat = (from, to, reason) => ({ ok: true, metrics: { netPnl: 0, netPnlPct: 0, gridProfit: 0, gridProfitPct: 0, initialProfit: 0, initialProfitPct: 0, initialPositionProfit: 0, floatingPnl: 0, maxDrawdownPct: 0, buys: 0, sells: 0, fills: 0, completedCycles: 0, feesPaid: 0, totalVolumeQuote: 0, investment: r8(investment), startPrice: 0, endPrice: last.c, closedReason: reason || 'no_entry', inventoryQty: 0 }, curve: [], from, to, candles: candlesIn.length });
    if (startIdx < 0 || startIdx >= candlesIn.length - 1) return flat(candlesIn[0].t, last.t, 'no_entry');

    const entry = candlesIn[startIdx].o;
    const specs = slotSpec(levels, entry, gridMode);
    const qty = num(cfg.orderQty, 0) > 0 ? num(cfg.orderQty, 0) : sizeOrderQty({ levels, entryPrice: entry, gridCount, feeRate, investment, lotSize });
    const both = cfg.fundingMode === 'both' || cfg.fundingMode === 'base';
    const initialFeeFactor = both ? 0 : 1;
    const slots = specs.map((sp) => ({
        s: sp.s, bp: sp.bp, sp: sp.sp, upper: sp.upper,
        side: sp.upper ? 'sell' : 'buy',
        lotQty: sp.upper ? qty : 0,
        lotCost: sp.upper ? entry * (1 + feeRate * initialFeeFactor) : 0,
        initial: sp.upper,
    }));
    const upperSlots = slots.filter((s) => s.upper);
    const initQuote = qty * entry * upperSlots.length;
    const initFee = initQuote * feeRate * initialFeeFactor;
    let cash = investment - initQuote - initFee;
    let feesPaid = initFee; let volume = initQuote;
    let buys = upperSlots.length; let sells = 0;
    let realizedInitial = 0; let realizedGrid = 0;
    let stopped = false; let closedReason = ''; let exitPrice = 0;

    const totalQtyHeld = () => slots.reduce((a, s) => a + s.lotQty, 0);
    const floatingAt = (px) => slots.reduce((a, s) => a + (s.lotQty > 0 ? s.lotQty * (px - s.lotCost) : 0), 0);
    const equityAt = (px) => cash + slots.reduce((a, s) => a + s.lotQty * px, 0);

    function clearResting() { for (const s of slots) { s.side = ''; } }
    function closeAll(px, behavior) {
        for (const s of slots) {
            if (!(s.lotQty > 1e-14)) continue;
            const q = s.lotQty; const quote = q * px; const fee = quote * feeRate;
            const proceeds = quote - fee; const cost = q * s.lotCost; const pnl = proceeds - cost;
            if (s.initial) realizedInitial += pnl; else realizedGrid += pnl;
            cash += proceeds; feesPaid += fee; volume += quote; sells += 1;
            s.lotQty = 0; s.lotCost = 0;
        }
    }
    function stopAll(px, reason, behavior) {
        if (stopped) return;
        clearResting();
        if (reason === 'range_exit' || behavior === 'convert_quote') closeAll(px, behavior);
        stopped = true; closedReason = reason; exitPrice = px;
    }
    function fillBuy(s, px) {
        const quote = qty * px; const fee = quote * feeRate;
        cash -= quote + fee; feesPaid += fee; volume += quote; buys += 1;
        s.lotQty = qty; s.lotCost = px * (1 + feeRate); s.initial = false; s.side = 'sell';
    }
    function fillSell(s, px) {
        const q = s.lotQty; if (!(q > 1e-14)) return;
        const quote = q * px; const fee = quote * feeRate; const proceeds = quote - fee;
        const pnl = proceeds - q * s.lotCost;
        if (s.initial) realizedInitial += pnl; else realizedGrid += pnl;
        cash += proceeds; feesPaid += fee; volume += quote; sells += 1;
        s.lotQty = 0; s.lotCost = 0; s.initial = false; s.side = 'buy';
    }
    function trailRebuild(close) {
        if (gridMode === 'geometric') { return; } // geometric trailing is not part of Altrady's backtester
        const step = levels[1] - levels[0]; if (!(step > 0)) return;
        let k = 0;
        const span = levels[levels.length - 1] - levels[0];
        const upBreak = cfg.trailingUp && close > levels[levels.length - 1] + 1e-12;
        const downBreak = cfg.trailingDown && close < levels[0] - 1e-12;
        if (upBreak) while (close > levels[0] + span * 0.5 + 1e-12) { for (let i = 0; i < levels.length; i += 1) levels[i] = roundToTick(levels[i] + step, tickSize); k += 1; if (k > 1000) break; }
        if (downBreak) while (close < levels[0] + span * 0.5 - 1e-12) { for (let i = 0; i < levels.length; i += 1) levels[i] = roundToTick(levels[i] - step, tickSize); k += 1; if (k > 1000) break; }
        if (!k) return;
        let heldQty = 0; let heldCost = 0;
        for (const s of slots) { if (s.lotQty > 0) { heldQty += s.lotQty; heldCost += s.lotQty * s.lotCost; } }
        const newSpecs = slotSpec(levels, close, gridMode);
        slots.length = 0;
        let remaining = heldQty; const avg = heldQty > 0 ? heldCost / heldQty : 0;
        for (const sp of newSpecs) slots.push({ s: sp.s, bp: sp.bp, sp: sp.sp, upper: sp.upper, side: sp.upper ? '' : 'buy', lotQty: 0, lotCost: 0, initial: false });
        const sellSlots = slots.filter((s) => s.upper);
        for (const s of sellSlots) {
            if (remaining >= qty * (1 - 1e-9)) { s.lotQty = qty; s.lotCost = avg; s.side = 'sell'; remaining -= qty; }
            else if (remaining <= 1e-12) {
                // Trailing up needs extra base for the new sell rungs; buy it with the quote reserve.
                const cost = qty * close; const fee = cost * feeRate;
                if (cash >= cost + fee) { cash -= cost + fee; feesPaid += fee; volume += cost; buys += 1; s.lotQty = qty; s.lotCost = close * (1 + feeRate); s.side = 'sell'; s.initial = false; }
            }
        }
        if (remaining > 1e-12 && sellSlots.length) {
            const s = sellSlots[sellSlots.length - 1];
            if (s.lotQty > 1e-12) { s.lotQty += remaining; s.side = 'sell'; } else { s.lotQty = remaining; s.lotCost = avg; s.side = 'sell'; }
        } else if (remaining > 1e-12) {
            // No sell slot above the new price: keep it on the highest slot as an unpriced holding.
            const s = slots[slots.length - 1]; s.lotQty += remaining; s.lotCost = avg; s.side = '';
        }
    }

    const tpOn = cfg.takeProfitEnabled === true && num(cfg.takeProfitPrice) > 0;
    const slOn = cfg.stopLossEnabled === true && num(cfg.stopLossPrice) > 0;
    const tp = num(cfg.takeProfitPrice); const sl = num(cfg.stopLossPrice);
    const behaviorTp = cfg.behaviorOnTp || 'convert_quote';
    const behaviorSl = cfg.behaviorOnSl || 'convert_quote';
    const behaviorAc = cfg.behaviorOnAutoClose || 'convert_quote';
    const autoOn = cfg.autoCloseEnabled === true && num(cfg.autoCloseHours) > 0;
    const autoMs = num(cfg.autoCloseHours, 24) * 3600000;
    const lowerExit = num(cfg.lowerExit, 0); const upperExit = num(cfg.upperExit, 0);
    const startMs = candlesIn[startIdx].t;

    const curve = [];
    const curveEvery = cfg.curveEvery || Math.max(1, Math.round(20 / intervalMinutes(cfg.interval || INTERVAL_5M)));
    let minEquity = equityAt(entry);
    curve.push({ t: candlesIn[startIdx].t, v: r8(equityAt(entry)) });
    let mark = entry;

    for (let ci = startIdx + 1; ci < candlesIn.length; ci += 1) {
        const c = candlesIn[ci];
        const bodyLo = Math.min(c.o, c.c); const bodyHi = Math.max(c.o, c.c);
        mark = c.c;
        for (const s of slots) {
            if (stopped) break;
            if (s.side === 'buy' && bodyLo <= s.bp) fillBuy(s, s.bp);
            else if (s.side === 'sell' && bodyHi >= s.sp) fillSell(s, s.sp);
        }
        if (!stopped && ((upperExit > 0 && bodyHi >= upperExit) || (lowerExit > 0 && bodyLo <= lowerExit))) {
            const px = bodyHi >= upperExit && upperExit > 0 ? upperExit : lowerExit;
            stopAll(px, 'range_exit', 'convert_quote');
        }
        if (!stopped && tpOn && bodyHi >= tp) stopAll(tp, 'take_profit', behaviorTp);
        if (!stopped && slOn && bodyLo <= sl) stopAll(sl, 'stop_loss', behaviorSl);
        if (!stopped && autoOn && c.t - startMs >= autoMs) stopAll(c.c, 'auto_close', behaviorAc);
        if (!stopped && (cfg.trailingUp || cfg.trailingDown)) trailRebuild(mark);
        const eq = equityAt(mark);
        if (eq < minEquity) minEquity = eq;
        if ((ci - startIdx) % curveEvery === 0 || ci === candlesIn.length - 1) curve.push({ t: c.t, v: r8(eq) });
    }

    const finalEquity = equityAt(last.c);
    const netPnl = finalEquity - investment;
    const floating = floatingAt(last.c);
    const heldQty = totalQtyHeld();
    return {
        ok: true,
        metrics: {
            netPnl: r8(netPnl), netPnlPct: r8((netPnl / investment) * 100),
            gridProfit: r8(realizedGrid), gridProfitPct: r8((realizedGrid / investment) * 100),
            initialProfit: r8(realizedInitial), initialProfitPct: r8((realizedInitial / investment) * 100),
            initialPositionProfit: r8(realizedInitial),
            floatingPnl: r8(floating), maxDrawdownPct: r8(Math.abs(Math.min(0, ((minEquity - investment) / investment) * 100))),
            buys, sells, fills: buys + sells, completedCycles: sells,
            feesPaid: r8(feesPaid), totalVolumeQuote: r8(volume), investment: r8(investment),
            startPrice: r8(entry), endPrice: r8(last.c),
            closedReason: stopped ? closedReason : 'period_end', inventoryQty: r8(heldQty),
            orderQty: r8(qty), levels: levels.length, interval: cfg.interval || INTERVAL_5M,
        },
        curve: curve.slice(-1500),
        from: candlesIn[startIdx].t, to: last.t, candles: candlesIn.length - startIdx,
    };
}

// ── Presets (Altrady-style optimizer outputs) ─────────────────────────────────
const GRID_COUNTS = [5, 10, 15, 20, 25, 30, 40, 50, 75, 100];

function makeConfig({ symbol, lower, upper, gridCount, gridMode = 'arithmetic', days, feeRate, tickSize, lotSize, interval, lowerExit = 0, upperExit = 0, investment = 1000 }) {
    return {
        symbol, lowerPrice: lower, upperPrice: upper, gridCount, gridMode, investmentAmount: investment, days, feeRate,
        takeProfitEnabled: false, takeProfitPrice: 0, stopLossEnabled: false, stopLossPrice: 0,
        fundingMode: 'quote', behaviorOnTp: 'convert_quote', behaviorOnSl: 'convert_quote', behaviorOnAutoClose: 'convert_quote',
        trailingUp: false, trailingDown: false, autoCloseEnabled: false, autoCloseHours: 24,
        tickSize, lotSize, interval, lowerExit, upperExit,
    };
}

function buildPresets(candles, symbol, days, feeRate = 0.001, opts = {}) {
    const lookback = opts.lookback || null;
    if (!lookback) throw new Error('buildPresets needs the hourly lookback for Altrady-style boundaries.');
    const tickSize = num(opts.tickSize, niceTick(candles[candles.length - 1].c));
    const lotSize = num(opts.lotSize, 0.001);
    const interval = opts.interval || intervalForDays(days);
    const b = computeBoundaries(lookback, days);
    const margin = b.exitMargin;
    const methods = [
        { key: 'atr', strategy: 'ATR Based', method: 'atrBased', range: b.atrBased },
        { key: 'bb', strategy: 'Bollinger Bands', method: 'bollingerBands', range: b.bollingerBands },
    ];
    const out = [];
    for (const m of methods) {
        const lowerPrice = Math.max(tickSize, roundToTick(m.range.lower, tickSize));
        const upperPrice = roundToTick(m.range.upper, tickSize);
        for (const gc of GRID_COUNTS) {
            const lowerExit = roundToTick(lowerPrice - margin, tickSize);
            const upperExit = roundToTick(upperPrice + margin, tickSize);
            const cfg = makeConfig({ symbol, lower: lowerPrice, upper: upperPrice, gridCount: gc, days, feeRate, tickSize, lotSize, interval, lowerExit, upperExit });
            let r; try { r = runBacktest(candles, cfg); } catch (_) { continue; }
            out.push({
                id: `${m.key}-${gc}`, strategy: m.strategy, boundaryMethod: m.method, gridCount: gc, gridMode: 'arithmetic', interval,
                lowerPrice, upperPrice, widthPct: r8(((upperPrice - lowerPrice) / ((upperPrice + lowerPrice) / 2)) * 100),
                // Altrady shows the backtest's upper/lower exit levels as Take Profit / Stop Loss.
                takeProfitEnabled: true, takeProfitPrice: upperExit, stopLossEnabled: true, stopLossPrice: lowerExit,
                lowerExit, upperExit,
                gridPnlPct: r.metrics.gridProfitPct, netPnlPct: r.metrics.netPnlPct,
                initialProfitPct: r.metrics.initialProfitPct, floatingPnlPct: r8((r.metrics.floatingPnl / Math.max(1, num(cfg.investmentAmount, 1000))) * 100),
                buys: r.metrics.buys, sells: r.metrics.sells, feesPaid: r.metrics.feesPaid, closedReason: r.metrics.closedReason,
                profitPerStepPct: roundToTick(profitPerStepAfterFeesPct(cfg), 0.01), days, rank: 0,
            });
        }
    }
    out.sort((x, y) => y.netPnlPct - x.netPnlPct || y.gridPnlPct - x.gridPnlPct || y.gridCount - x.gridCount);
    return out.map((p, i) => ({ ...p, rank: i + 1 }));
}

async function presetsFor(symbol, days = 14, feeRate = 0.001) {
    const sym = String(symbol || '').toUpperCase();
    const d = Math.round(clamp(num(days, 14), 7, 30) <= 7 ? 7 : num(days, 14) <= 14 ? 14 : 30);
    const interval = intervalForDays(d);
    const [candles, lookback, filters] = await Promise.all([
        fetchBacktestCandles(sym, d, interval), fetchLookbackHourly(sym, d), filtersFor(sym),
    ]);
    const b = computeBoundaries(lookback, d);
    const presets = buildPresets(candles, sym, d, feeRate, { lookback, tickSize: filters.tickSize, lotSize: filters.lotSize, interval });
    return {
        ok: true, symbol: sym, days: d, price: b.price, atrPct: r8((b.atrHalf / b.price) * 100), bbHalfPct: r8((b.bbHalf / b.price) * 100),
        interval, tickSize: filters.tickSize, lotSize: filters.lotSize, exitMargin: r8(b.exitMargin),
        boundaries: { bb: b.bollingerBands, atr: b.atrBased, recentHighLow: b.recentHighLow }, presets,
    };
}

// ── Backtest modal API ───────────────────────────────────────────────────────
function normalizeBacktestBody(body = {}) {
    const rawSymbol = String(body.symbol || '').trim().toUpperCase();
    if (!/^[A-Z0-9]{5,20}$/.test(rawSymbol)) throw new Error('Choose a valid spot pair like SOLUSDT.');
    const lowerPrice = num(body.lowerPrice, 0); const upperPrice = num(body.upperPrice, 0);
    if (!(lowerPrice > 0) || !(upperPrice > lowerPrice)) throw new Error('Grid range is invalid: lower price must be positive and below upper price.');
    const gridCount = Math.round(clamp(num(body.gridCount, 15), 2, 100));
    const gridMode = body.gridMode === 'arithmetic' ? 'arithmetic' : 'geometric';
    const investmentAmount = num(body.investmentAmount, 0);
    if (!(investmentAmount > 0)) throw new Error('Investment amount must be greater than 0.');
    const days = Math.round(clamp(num(body.days, 7), 1, 30));
    const BEH = new Set(['convert_quote', 'convert_base', 'cancel']);
    const interval = body.interval === INTERVAL_1M || body.interval === INTERVAL_5M ? body.interval : intervalForDays(days);
    return {
        symbol: rawSymbol, lowerPrice, upperPrice, gridCount, gridMode, investmentAmount, days, interval,
        tickSize: num(body.tickSize, 0), lotSize: num(body.lotSize, 0),
        lowerExit: Math.max(0, num(body.lowerExit, 0)), upperExit: Math.max(0, num(body.upperExit, 0)),
        feeRate: clamp(num(body.feeRate, 0.001), 0, 0.05),
        takeProfitEnabled: body.takeProfitEnabled === true, takeProfitPrice: num(body.takeProfitPrice, 0),
        stopLossEnabled: body.stopLossEnabled === true, stopLossPrice: num(body.stopLossPrice, 0),
        fundingMode: body.fundingMode === 'both' || body.fundingMode === 'base' ? 'both' : 'quote',
        behaviorOnTp: BEH.has(body.behaviorOnTp) ? body.behaviorOnTp : 'convert_quote',
        behaviorOnSl: BEH.has(body.behaviorOnSl) ? body.behaviorOnSl : 'convert_quote',
        behaviorOnAutoClose: BEH.has(body.behaviorOnAutoClose) ? body.behaviorOnAutoClose : 'convert_quote',
        trailingUp: body.trailingUp === true, trailingDown: body.trailingDown === true,
        autoCloseEnabled: body.autoCloseEnabled === true, autoCloseHours: clamp(num(body.autoCloseHours, 24), 1, 8760),
        orderQty: Math.max(0, num(body.orderQty, 0)), curveEvery: 0,
    };
}

async function backtest(body) {
    const cfg = normalizeBacktestBody(body);
    const interval = cfg.interval;
    const [candles, filters] = await Promise.all([fetchBacktestCandles(cfg.symbol, cfg.days, interval), filtersFor(cfg.symbol)]);
    if (!(cfg.tickSize > 0)) cfg.tickSize = filters.tickSize;
    if (!(cfg.lotSize > 0)) cfg.lotSize = filters.lotSize;
    // Test/QA override: allow a shorter visible window without changing the request contract.
    const res = runBacktest(candles, cfg);
    return {
        ...res, symbol: cfg.symbol, days: cfg.days, interval,
        range: { lower: cfg.lowerPrice, upper: cfg.upperPrice }, gridCount: cfg.gridCount, gridMode: cfg.gridMode, investment: cfg.investmentAmount,
        orderQty: res.metrics.orderQty, takeProfitEnabled: cfg.takeProfitEnabled, stopLossEnabled: cfg.stopLossEnabled,
    };
}

// ── Grid picks (4 consecutive 7d windows, median Net PnL) ─────────────────────
const PICKS = ['SOLUSDT', 'BTCUSDT', 'ETHUSDT', 'BNBUSDT', 'XRPUSDT', 'ADAUSDT', 'LINKUSDT', 'AVAXUSDT', 'SUIUSDT', 'DOGEUSDT'];
const _picksCache = new Map();
function median(arr) { const s = [...arr].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; }
async function picks(risk = 'medium') {
    const key = ['low', 'medium', 'high'].includes(risk) ? risk : 'medium';
    const hit = _picksCache.get(key);
    if (hit && Date.now() - hit.at < 115000) return hit.value;
    const gridCount = key === 'low' ? 25 : key === 'high' ? 10 : 15;
    const scale = key === 'low' ? 0.65 : key === 'high' ? 1.3 : 1.0;
    const feeRate = 0.001; const interval = INTERVAL_5M; const windowBars = 7 * barsPerDay(interval);
    const loadOne = async (sym) => {
        try {
            const [all, lookback, filters] = await Promise.all([fetchBacktestCandles(sym, 28, interval), fetchLookbackHourly(sym, 7, 'now'), filtersFor(sym)]);
            if (all.length < windowBars * 2) return null;
            const recent = all.slice(-windowBars);
            const b = computeBoundaries(lookback, 7);
            const tick = filters.tickSize; const lot = filters.lotSize;
            let half = b.atrHalf * scale;
            half = clamp(half, b.price * 0.02, b.price * 0.5);
            const lowerPrice = roundToTick(Math.max(tick, b.price - half), tick);
            const upperPrice = roundToTick(b.price + half, tick);
            const margin = b.exitMargin;
            const lowerExit = roundToTick(lowerPrice - margin, tick);
            const upperExit = roundToTick(upperPrice + margin, tick);
            const cfg = makeConfig({ symbol: sym, lower: lowerPrice, upper: upperPrice, gridCount, days: 7, feeRate, tickSize: tick, lotSize: lot, interval, lowerExit, upperExit });
            // Share this exact 7d slice with the modal cache so a pick opened and backtested on
            // Last 7 days matches windowPnls[0].
            cacheKlines(`${sym}:${interval}:${windowBars}`, recent);
            const nets = []; let firstGridPct = 0;
            for (let w = 0; w < 4; w += 1) {
                const end = all.length - w * windowBars; const start = Math.max(0, end - windowBars);
                const slice = all.slice(start, end); if (slice.length < 100) break;
                const r = runBacktest(slice, cfg);
                nets.push(roundToTick(r.metrics.closedReason === 'no_entry' ? 0 : r.metrics.netPnlPct, 0.01));
                if (w === 0) firstGridPct = r.metrics.closedReason === 'no_entry' ? 0 : r.metrics.gridProfitPct;
            }
            if (!nets.length) return null;
            const heldRounded = nets.filter((v) => v > 0).length;
            return {
                symbol: sym, price: b.price, medianPnl: roundToTick(median(nets), 0.01), windowsHeld: heldRounded, windowsTotal: nets.length, windowPnls: nets,
                risk: key, gridCount, gridMode: 'arithmetic', lowerPrice, upperPrice, widthPct: r8(((upperPrice - lowerPrice) / ((upperPrice + lowerPrice) / 2)) * 100),
                takeProfitEnabled: true, takeProfitPrice: upperExit, stopLossEnabled: true, stopLossPrice: lowerExit,
                lowerExit, upperExit, days: 7, interval, gridPnlPct: firstGridPct, windowNet0: nets[0],
            };
        } catch (_) { return null; }
    };
    const results = await Promise.all(PICKS.map(loadOne));
    const failed = [];
    results.forEach((r, i) => { if (!r) failed.push(i); });
    if (failed.length) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        const retry = await Promise.all(failed.map((i) => loadOne(PICKS[i])));
        failed.forEach((idx, k) => { results[idx] = retry[k]; });
    }
    const clean = results.filter(Boolean).sort((a, b) => b.medianPnl - a.medianPnl).slice(0, 10);
    const value = { ok: true, risk: key, picks: clean, periodDays: 7, windows: 4, interval };
    // Only cache a complete scan so one transient exchange hiccup cannot stick for the TTL.
    if (clean.length === PICKS.length) _picksCache.set(key, { at: Date.now(), value });
    return value;
}

module.exports = {
    fetchSpotKlines, fetchBacktestCandles, fetchLookbackHourly, spotPrice, computeBoundaries, computeLevels,
    runBacktest, backtest, presetsFor, buildPresets, picks, normalizeBacktestBody, intervalForDays, filtersFor,
};
