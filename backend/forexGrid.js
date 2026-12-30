'use strict';

// Forex Grid backtest + Grid-pick suggestions for OANDA grids.
//
// The simulator mirrors the OANDA grid engine in gridBot.js (classic ladder):
//   - N grid levels sit on the range (inclusive endpoints), spaced
//     arithmetically or geometrically and rounded to the instrument tick;
//   - every level sizes its order as floor((investment / N) / levelPrice) in
//     whole OANDA units;
//   - a long/neutral grid rests BUY orders below the market; each fill rests a
//     paired SELL one level above for the same units; a sell fill completes the
//     cycle and re-arms the buy at its original level;
//   - a short grid rests SELL orders above the market and buys them back one
//     level below;
//   - OANDA commission is zero on the standard account, so the cost model is
//     half of the instrument's reference spread per fill (one full spread per
//     round trip);
//   - optional whole-grid take profit / stop loss / auto-close and trailing
//     match the gridBot.js engine fields.
//
// The same pure simulator drives the preset cards, Grid picks and the
// "Run Backtest" modal, so a card and the modal opened on the same period use
// the same candles and rules.

const forexData = require('./forexData');
const { computeBoundaries } = require('./spotGridBacktest');

const num = (v, f = 0) => { const n = Number(v); return Number.isFinite(n) ? n : f; };
const r8 = (v) => Number(Number(v).toFixed(8));
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);

const FX_SYMBOL_RE = /^[A-Z]{3}_[A-Z]{3}$/;
const FX_PICK_SYMBOLS = ['EUR_USD', 'GBP_USD', 'AUD_USD', 'NZD_USD', 'XAU_USD'];
const GRID_COUNTS = [5, 10, 15, 20, 25, 30, 40, 50, 75, 100];
const INTERVAL = '15m';
const STEP_MS = 15 * 60000;
const DAY_MS = 86400000;

// ── instruments / formatting helpers ────────────────────────────────────────
function normalizeSymbol(raw) {
    const s = String(raw || '').trim().toUpperCase();
    if (!FX_SYMBOL_RE.test(s)) throw new Error('Choose a valid OANDA pair like EUR_USD.');
    if (!/_USD$/.test(s)) throw new Error('OANDA grid bots support USD-quoted pairs like EUR_USD, GBP_USD or XAU_USD.');
    return s;
}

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
function floorToStep(v, step) {
    const s = num(step, 0); if (!(s > 0)) return Number(v);
    const d = decimalsOf(s);
    return Number((Math.floor(v / s + 1e-12) * s).toFixed(d));
}

async function specsFor(symbol) {
    const sym = normalizeSymbol(symbol);
    let inst = null;
    try { inst = await require('./instruments').getInstrument(sym); } catch (_) { inst = null; }
    const fallbackTick = /^XAU_/.test(sym) ? 0.01 : /^XAG_/.test(sym) ? 0.001 : 0.00001;
    const tickSize = num(inst?.tickSize, 0) > 0 ? num(inst.tickSize) : fallbackTick;
    const pipSize = num(inst?.pipSize, 0) > 0 ? num(inst.pipSize) : (/^XAU_/.test(sym) ? 0.1 : /^XAG_/.test(sym) ? 0.001 : 0.0001);
    const spreadPips = num(inst?.spreadPips, 0) > 0 ? num(inst.spreadPips) : 1;
    const lotSize = num(inst?.lotStep, 0) > 0 ? num(inst.lotStep) : 1;
    const minQty = num(inst?.minSize, 0) > 0 ? num(inst.minSize) : lotSize;
    const precision = decimalsOf(tickSize);
    const [base, quote] = sym.split('_');
    return {
        symbol: sym, base, quote, tickSize, pipSize, spreadPips, lotSize, minQty, precision,
        displaySymbol: inst?.displaySymbol || `${base}/${quote}`,
        displayPrecision: precision,
    };
}

// Half of the reference spread is paid on each fill (the bar series is mid).
function feeRateFor(price, specs) {
    const p = num(price, 0) > 0 ? num(price) : 1;
    return Math.max(0, (num(specs?.spreadPips, 0) * num(specs?.pipSize, 0) / 2) / p);
}

function isMetalSymbol(symbol) { return /^XAU_|^XAG_/.test(String(symbol || '')); }

// FX volatility is a fraction of crypto's: hourly ATR gives ~0.2-0.45% half-ranges
// for EUR/GBP/AUD/NZD and ~0.8-1.5% for gold. The crypto defaults (1.5% floor
// here, 2% in picks) forced every pair into a 4%-wide range that price barely
// crossed in a week, so use asset-appropriate bounds instead.
function fxBoundaryOpts(symbol) {
    const metal = isMetalSymbol(symbol);
    return {
        atrMinHalfPct: metal ? 0.005 : 0.002,
        atrMaxHalfPct: metal ? 0.10 : 0.03,
        bbMinHalfPct: metal ? 0.008 : 0.003,
        bbMaxHalfPct: metal ? 0.15 : 0.05,
    };
}

// Fit a 7-day half-range at `refPrice` from hourly candles that end before the
// period being tested. Floors on range also guarantee that level spacing stays
// at least 2x the reference spread (so a completed cycle is positive after cost).
function fitHalf(lookback, refPrice, specs, gridCount, scale) {
    const raw = computeBoundaries(lookback, 7, { atrMinHalfPct: 0, atrMaxHalfPct: 10, bbMinHalfPct: 0, bbMaxHalfPct: 10 });
    const bounds = fxBoundaryOpts(specs.symbol);
    const spreadPrice = num(specs.spreadPips, 0) * num(specs.pipSize, 0);
    const floorPct = gridCount > 1 && refPrice > 0 ? (spreadPrice * (gridCount - 1)) / refPrice : 0;
    const minPct = Math.max(bounds.atrMinHalfPct, floorPct);
    const half = clamp(raw.atrHalf * clamp(num(scale, 1), 0.1, 3), refPrice * minPct, refPrice * bounds.atrMaxHalfPct);
    return { half, raw };
}

// Classic grid ladder: N levels including both endpoints (mirrors gridBot.computeGridLevels).
function computeLevels({ lowerPrice, upperPrice, gridCount, gridMode, tickSize }) {
    const lower = num(lowerPrice, 0); const upper = num(upperPrice, 0);
    const n = Math.round(num(gridCount, 15));
    if (!(lower > 0) || !(upper > lower)) throw new Error('Grid range is invalid: lower price must be positive and below upper price.');
    if (!(n >= 2 && n <= 100)) throw new Error('Grid quantity must be between 2 and 100.');
    const tick = num(tickSize, 0) > 0 ? num(tickSize, 0) : 0.00001;
    const out = [];
    if (gridMode === 'geometric') {
        const ratio = Math.pow(upper / lower, 1 / (n - 1));
        for (let i = 0; i < n; i += 1) out.push(i === n - 1 ? upper : lower * Math.pow(ratio, i));
    } else {
        const spacing = (upper - lower) / (n - 1);
        for (let i = 0; i < n; i += 1) out.push(i === n - 1 ? upper : lower + i * spacing);
    }
    const rounded = out.map((p) => roundToTick(p, tick));
    rounded[0] = roundToTick(lower, tick);
    rounded[n - 1] = roundToTick(upper, tick);
    for (let i = 1; i < n; i += 1) if (!(rounded[i] > rounded[i - 1])) rounded[i] = Number((rounded[i - 1] + tick).toFixed(decimalsOf(tick)));
    return rounded;
}

// ── Candle feeds ────────────────────────────────────────────────────────────
const _candleCache = new Map();
const _hourCache = new Map();
const _picksCache = new Map();
const _presetsCache = new Map();

function cacheGet(map, key, ttl) {
    const hit = map.get(key);
    if (hit && Date.now() - hit.at < ttl) return hit.value;
    return null;
}
function cacheSet(map, key, value, max = 160) {
    map.set(key, { at: Date.now(), value });
    if (map.size > max) map.delete(map.keys().next().value);
    return value;
}
function mapBar(c) { return { t: Number(c.time), o: num(c.open), h: num(c.high), l: num(c.low), c: num(c.close), v: num(c.volume) }; }
function bucketEnd(now = Date.now()) { return Math.floor(now / STEP_MS) * STEP_MS; }

// Closed 5m candles in the last `days` calendar days, ending at the start of the
// current (still-forming) 5m bucket so every bar is final.
async function fetchCandles(symbol, days = 14) {
    const sym = normalizeSymbol(symbol);
    const end = bucketEnd();
    const from = end - Math.round(clamp(num(days, 14), 1, 30)) * DAY_MS;
    const key = `${sym}|${from}|${end}`;
    const hit = cacheGet(_candleCache, key, 120000);
    if (hit) return hit;
    const raw = await forexData.getCandlesRange(sym, INTERVAL, from, end, { maxBars: 40000 });
    const rows = (raw || []).map(mapBar)
        .filter((x) => x.t >= from && x.t < end && x.t + STEP_MS <= Date.now() && x.c > 0)
        .sort((a, b) => a.t - b.t);
    if (rows.length < 30) throw new Error(`Not enough 5-minute candles returned for ${sym}.`);
    return cacheSet(_candleCache, key, rows);
}

// Closed hourly candles in [fromMs, toMs) — used for volatility / range sizing.
async function fetchHourly(symbol, fromMs, toMs) {
    const sym = normalizeSymbol(symbol);
    const to = Math.floor(Number(toMs) / 3600000) * 3600000;
    const from = Math.floor(Number(fromMs) / 3600000) * 3600000;
    const key = `${sym}|${from}|${to}`;
    const hit = cacheGet(_hourCache, key, 10 * 60000);
    if (hit) return hit;
    const raw = await forexData.getCandlesRange(sym, '1h', from, to, { maxBars: 6000 });
    const rows = (raw || []).map(mapBar).filter((x) => x.t >= from && x.t < to && x.t + 3600000 <= Date.now() && x.c > 0).sort((a, b) => a.t - b.t);
    if (rows.length < 24) throw new Error(`Not enough hourly candles returned for ${sym}.`);
    return cacheSet(_hourCache, key, rows);
}

// ── Simulator ───────────────────────────────────────────────────────────────
function emptyMetrics(extra = {}) {
    return {
        netPnl: 0, netPnlPct: 0, gridProfit: 0, gridProfitPct: 0, initialProfit: 0, initialProfitPct: 0,
        initialPositionProfit: 0, floatingPnl: 0, maxDrawdownPct: 0, buys: 0, sells: 0, fills: 0,
        completedCycles: 0, feesPaid: 0, totalVolumeQuote: 0, investment: 0, startPrice: 0, endPrice: 0,
        closedReason: 'no_entry', inventoryQty: 0, orderQty: 0, levels: 0, interval: INTERVAL, ...extra,
    };
}

function runBacktest(candlesIn, cfgIn = {}) {
    if (!Array.isArray(candlesIn) || candlesIn.length < 2) throw new Error('Not enough candles for a backtest.');
    const cfg = { ...cfgIn };
    const investment = Math.max(1, num(cfg.investmentAmount, 1000));
    const feeRate = clamp(num(cfg.feeRate, 0), 0, 0.05);
    const gridCount = Math.round(clamp(num(cfg.gridCount, 15), 2, 100));
    const gridMode = cfg.gridMode === 'geometric' ? 'geometric' : 'arithmetic';
    const tickSize = num(cfg.tickSize, 0) > 0 ? num(cfg.tickSize, 0) : 0.00001;
    const lotSize = num(cfg.lotSize, 0) > 0 ? num(cfg.lotSize, 0) : (num(cfg.minQty, 0) > 0 ? num(cfg.minQty, 0) : 1);
    const minQty = num(cfg.minQty, 0) > 0 ? num(cfg.minQty, 0) : lotSize;
    const short = cfg.direction === 'short';
    const levels = computeLevels({ lowerPrice: cfg.lowerPrice, upperPrice: cfg.upperPrice, gridCount, gridMode, tickSize });
    const loR = levels[0]; const hiR = levels[levels.length - 1];
    const last = candlesIn[candlesIn.length - 1];
    const flat = (from, to, reason) => ({
        ok: true,
        metrics: emptyMetrics({ investment: r8(investment), startPrice: 0, endPrice: last.c, closedReason: reason || 'no_entry', levels: levels.length }),
        curve: [], from, to, candles: candlesIn.length,
    });

    const startIdx = candlesIn.findIndex((c) => c.c > loR && c.c < hiR);
    if (startIdx < 0 || startIdx >= candlesIn.length - 1) return flat(candlesIn[0].t, last.t, 'no_entry');

    const entry = num(cfg.entryPrice, 0) > 0 ? num(cfg.entryPrice, 0) : num(candlesIn[startIdx].o, 0) || candlesIn[startIdx].c;
    const qtyAtLevel = (px) => floorToStep((investment / gridCount) / px, lotSize);
    const qtyAt = levels.map((p) => qtyAtLevel(p));
    if (!(qtyAt[gridCount - 1] >= minQty)) {
        throw new Error(`Investment is too small for ${gridCount} grid levels on ${cfg.symbol || 'this pair'}: each level needs at least ${minQty} unit (OANDA minimum). Increase the investment or reduce the grid count.`);
    }

    // Slot state: an order resting at a level and/or a lot opened at that level.
    const price = levels.slice();
    const orderSide = new Array(gridCount).fill('');   // 'buy' | 'sell' | ''
    const orderRole = new Array(gridCount).fill('');   // 'entry' | 'exit'
    const orderQty = new Array(gridCount).fill(0);
    const orderSource = new Array(gridCount).fill(-1);
    const lots = new Array(gridCount).fill(null);       // { qty, px, cost } long: cost incl entry fee; short: proceeds net of entry fee

    const entrySide = short ? 'sell' : 'buy';
    const exitSide = short ? 'buy' : 'sell';
    const shouldEnterAt = (px, ref) => (short ? px > ref : px < ref);
    const armEntry = (i) => {
        if (orderSide[i] || lots[i]) return;
        orderSide[i] = entrySide; orderRole[i] = 'entry'; orderQty[i] = qtyAtLevel(price[i]); orderSource[i] = -1;
    };
    for (let i = 0; i < gridCount; i += 1) {
        if (shouldEnterAt(price[i], entry) && qtyAt[i] >= minQty) armEntry(i);
    }

    let feesPaid = 0; let realized = 0; let buys = 0; let sells = 0; let completedCycles = 0; let volume = 0;
    let stopped = false; let closedReason = ''; let exitPrice = 0;
    const lotsTotal = () => lots.reduce((a, l) => a + (l ? l.qty : 0), 0);
    const floatingAt = (px) => lots.reduce((a, l) => {
        if (!l) return a;
        return a + (short ? (l.cost - l.qty * px) : (l.qty * px - l.cost));
    }, 0);
    const equityAt = (px) => investment + realized + floatingAt(px);

    function openLot(i, qty, fillPx) {
        const q = qty; const notional = q * fillPx; const fee = notional * feeRate;
        feesPaid += fee; volume += notional;
        if (short) { sells += 1; lots[i] = { qty: q, px: fillPx, cost: notional - fee }; }
        else { buys += 1; lots[i] = { qty: q, px: fillPx, cost: notional + fee }; }
    }
    function closeLot(i, fillPx, isCycle = false) {
        const l = lots[i]; if (!l) return;
        const notional = l.qty * fillPx; const fee = notional * feeRate;
        feesPaid += fee; volume += notional;
        if (short) { buys += 1; realized += (l.cost - (notional + fee)); }
        else { sells += 1; realized += ((notional - fee) - l.cost); }
        if (isCycle) completedCycles += 1;
        lots[i] = null;
    }
    function closeAllLots(fillPx) {
        for (let i = 0; i < gridCount; i += 1) if (lots[i]) closeLot(i, fillPx, false);
    }
    function clearAllOrders() {
        for (let i = 0; i < gridCount; i += 1) { orderSide[i] = ''; orderRole[i] = ''; orderQty[i] = 0; orderSource[i] = -1; }
    }
    function placeExit(entryIdx) {
        const target = short ? entryIdx - 1 : entryIdx + 1;
        if (target < 0 || target >= gridCount) return;
        if (orderSide[target]) return; // engine logs a warning and waits for the next rebuild
        const l = lots[entryIdx]; if (!l) return;
        orderSide[target] = exitSide; orderRole[target] = 'exit'; orderQty[target] = l.qty; orderSource[target] = entryIdx;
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
    const curveEvery = cfg.curveEvery || Math.max(1, Math.round(20 / 5));
    curve.push({ t: candlesIn[startIdx].t, v: r8(equityAt(entry)) });
    let minEquity = equityAt(entry);

    for (let ci = startIdx + 1; ci < candlesIn.length; ci += 1) {
        const c = candlesIn[ci];
        // Fill flags are snapshotted at candle start, so orders armed by a fill
        // in this candle only become fillable on the next candle.
        const fillFlag = new Array(gridCount).fill(false);
        for (let i = 0; i < gridCount; i += 1) {
            if (!orderSide[i]) continue;
            if (orderRole[i] === 'entry') {
                if (orderSide[i] === 'buy' && c.l <= price[i]) fillFlag[i] = true;
                else if (orderSide[i] === 'sell' && c.h >= price[i]) fillFlag[i] = true;
            } else {
                if (orderSide[i] === 'sell' && c.h >= price[i]) fillFlag[i] = true;
                else if (orderSide[i] === 'buy' && c.l <= price[i]) fillFlag[i] = true;
            }
        }
        for (let i = 0; i < gridCount; i += 1) {
            if (!fillFlag[i] || !orderSide[i]) continue;
            const role = orderRole[i]; const side = orderSide[i]; const qty = orderQty[i]; const source = orderSource[i];
            orderSide[i] = ''; orderRole[i] = ''; orderQty[i] = 0; orderSource[i] = -1;
            if (side === entrySide) {
                openLot(i, qty, price[i]);
            } else {
                if (source >= 0 && lots[source]) {
                    closeLot(source, price[i], true);
                    if (!lots[source]) armEntry(source);
                }
            }
        }
        // Every open lot gets its paired exit on the next free level (the engine
        // clears a filled level's order before placing the pair, so cascades work).
        for (let i = 0; i < gridCount; i += 1) {
            if (!lots[i]) continue;
            let hasExit = false;
            for (let j = 0; j < gridCount; j += 1) {
                if (orderRole[j] === 'exit' && orderSource[j] === i) { hasExit = true; break; }
            }
            if (!hasExit) placeExit(i);
        }

        // Whole-grid exits (checked after fills, on the same candle's range).
        // Long/neutral: SL below the range, TP above it. Short: mirrored — SL above
        // the range (price rising against the short), TP below it (price falling).
        let exit = null;
        if (short) {
            if (slOn && c.h >= sl) exit = { price: sl, reason: 'stop_loss', behavior: behaviorSl };
            else if (tpOn && c.l <= tp) exit = { price: tp, reason: 'take_profit', behavior: behaviorTp };
            else if (upperExit > 0 && c.h >= upperExit) exit = { price: upperExit, reason: 'range_exit', behavior: 'convert_quote' };
            else if (lowerExit > 0 && c.l <= lowerExit) exit = { price: lowerExit, reason: 'range_exit', behavior: 'convert_quote' };
            else if (autoOn && c.t - startMs >= autoMs) exit = { price: c.c, reason: 'auto_close', behavior: behaviorAc };
        } else {
            if (slOn && c.l <= sl) exit = { price: sl, reason: 'stop_loss', behavior: behaviorSl };
            else if (tpOn && c.h >= tp) exit = { price: tp, reason: 'take_profit', behavior: behaviorTp };
            else if (lowerExit > 0 && c.l <= lowerExit) exit = { price: lowerExit, reason: 'range_exit', behavior: 'convert_quote' };
            else if (upperExit > 0 && c.h >= upperExit) exit = { price: upperExit, reason: 'range_exit', behavior: 'convert_quote' };
            else if (autoOn && c.t - startMs >= autoMs) exit = { price: c.c, reason: 'auto_close', behavior: behaviorAc };
        }
        if (exit) {
            clearAllOrders();
            if (exit.behavior === 'convert_quote') closeAllLots(exit.price);
            stopped = true; closedReason = exit.reason; exitPrice = exit.price;
            break;
        }

        // Trailing range (mirrors gridBot.maybeTrail + rebuildLadder).
        if (cfg.trailingUp || cfg.trailingDown) {
            const geometric = gridMode === 'geometric';
            const spacing = geometric ? null : price[1] - price[0];
            const ratio = geometric ? price[1] / price[0] : null;
            let shift = 0;
            if (cfg.trailingUp && c.c > price[gridCount - 1] + 1e-12) {
                shift = geometric ? Math.ceil(Math.log(c.c / price[gridCount - 1]) / Math.log(ratio) - 1e-9)
                    : Math.ceil((c.c - price[gridCount - 1]) / spacing - 1e-9);
                shift = Math.max(1, shift);
            } else if (cfg.trailingDown && c.c < price[0] - 1e-12) {
                const count = geometric ? Math.ceil(Math.log(price[0] / c.c) / Math.log(ratio) - 1e-9)
                    : Math.ceil((price[0] - c.c) / spacing - 1e-9);
                shift = -Math.max(1, count);
            }
            if (shift) {
                shift = clamp(shift, -500, 500);
                clearAllOrders();
                const closeLots = (shift > 0 && !short) || (shift < 0 && short);
                if (closeLots) closeAllLots(c.c);
                const factor = geometric ? Math.pow(ratio, shift) : null;
                for (let i = 0; i < gridCount; i += 1) {
                    price[i] = roundToTick(geometric ? price[i] * factor : price[i] + shift * spacing, tickSize);
                }
                // rebuildLadder: exits for every held lot first, then entries on free levels.
                for (let i = 0; i < gridCount; i += 1) if (lots[i]) placeExit(i);
                for (let i = 0; i < gridCount; i += 1) {
                    if (orderSide[i] || lots[i]) continue;
                    if (!shouldEnterAt(price[i], c.c)) continue;
                    if (!(qtyAtLevel(price[i]) >= minQty)) continue;
                    orderSide[i] = entrySide; orderRole[i] = 'entry'; orderQty[i] = qtyAtLevel(price[i]); orderSource[i] = -1;
                }
            }
        }

        const eq = equityAt(c.c);
        if (eq < minEquity) minEquity = eq;
        if ((ci - startIdx) % curveEvery === 0 || ci === candlesIn.length - 1) curve.push({ t: c.t, v: r8(eq) });
    }

    const finalPrice = stopped ? exitPrice : last.c;
    const floating = floatingAt(finalPrice);
    const netPnl = realized + floating;
    const entryLevels = levels.map((p, i) => (shouldEnterAt(p, entry) ? i : -1)).filter((i) => i >= 0);
    const orderQtyMetric = entryLevels.length ? qtyAt[entryLevels[0]] : qtyAt[0];
    const invQty = lotsTotal();
    return {
        ok: true,
        metrics: {
            netPnl: r8(netPnl), netPnlPct: r8((netPnl / investment) * 100),
            gridProfit: r8(realized), gridProfitPct: r8((realized / investment) * 100),
            initialProfit: 0, initialProfitPct: 0, initialPositionProfit: 0,
            floatingPnl: r8(floating), maxDrawdownPct: r8(Math.abs(Math.min(0, ((minEquity - investment) / investment) * 100))),
            buys, sells, fills: buys + sells, completedCycles,
            feesPaid: r8(feesPaid), totalVolumeQuote: r8(volume), investment: r8(investment),
            startPrice: r8(entry), endPrice: r8(finalPrice),
            closedReason: stopped ? closedReason : 'period_end', inventoryQty: r8(short ? -invQty : invQty),
            orderQty: r8(orderQtyMetric), levels: gridCount, interval: INTERVAL, direction: short ? 'short' : (cfg.direction === 'long' ? 'long' : 'neutral'),
        },
        curve: curve.slice(-1500),
        from: candlesIn[startIdx].t, to: last.t, candles: candlesIn.length - startIdx,
    };
}

function makeConfig(opts) {
    return {
        symbol: opts.symbol, lowerPrice: opts.lower, upperPrice: opts.upper, gridCount: opts.gridCount, gridMode: opts.gridMode || 'arithmetic',
        investmentAmount: opts.investment, direction: opts.direction || 'neutral', days: opts.days, feeRate: opts.feeRate,
        tickSize: opts.tickSize, lotSize: opts.lotSize, minQty: opts.minQty, interval: INTERVAL,
        takeProfitEnabled: false, takeProfitPrice: 0, stopLossEnabled: false, stopLossPrice: 0,
        behaviorOnTp: 'convert_quote', behaviorOnSl: 'convert_quote', behaviorOnAutoClose: 'convert_quote',
        trailingUp: false, trailingDown: false, autoCloseEnabled: false, autoCloseHours: 24,
        lowerExit: opts.lowerExit || 0, upperExit: opts.upperExit || 0,
    };
}

function profitPerStepAfterFeesPct({ lower, upper, gridCount, gridMode, feeRate }) {
    const lo = num(lower, 0); const hi = num(upper, 0); const n = Math.max(2, Math.round(num(gridCount, 15)));
    if (!(lo > 0) || !(hi > lo)) return 0;
    let gross;
    if (gridMode === 'geometric') gross = (Math.pow(hi / lo, 1 / (n - 1)) - 1) * 100;
    else gross = (((hi - lo) / (n - 1)) / ((hi + lo) / 2)) * 100;
    return Math.max(0, gross - num(feeRate, 0) * 200);
}

// ── Presets ─────────────────────────────────────────────────────────────────
function buildPresets(candles, lookback, symbol, days, specs, feeRate, opts = {}) {
    if (!lookback || lookback.length < 30) throw new Error('Not enough hourly history to size the grid range.');
    const tickSize = num(specs.tickSize, 0.00001);
    const bounds = opts.bounds || fxBoundaryOpts(symbol);
    const centerPrice = num(opts.centerPrice, 0) > 0 ? num(opts.centerPrice) : 0;
    const b = computeBoundaries(lookback, days, centerPrice ? { ...bounds, centerPrice } : bounds);
    const margin = b.exitMargin;
    const methods = [
        { key: 'atr', strategy: 'ATR Based', method: 'atrBased', range: b.atrBased },
        { key: 'bb', strategy: 'Bollinger Bands', method: 'bollingerBands', range: b.bollingerBands },
    ];
    // Size each card to the capital it actually needs: FX pairs fit in $1,000,
    // while metals need enough USD for one whole ounce/unit per level at the
    // card's own grid count (using the 100-grid capital for a 5-grid gold card
    // would dilute its PnL% twenty-fold).
    const out = [];
    for (const m of methods) {
        const lowerPrice = Math.max(tickSize, roundToTick(m.range.lower, tickSize));
        const upperPrice = roundToTick(m.range.upper, tickSize);
        if (!(upperPrice > lowerPrice)) continue;
        for (const gc of GRID_COUNTS) {
            const cardInvestment = Math.max(1000, Math.ceil((gc * upperPrice * specs.minQty) / 100) * 100);
            const lowerExit = roundToTick(Math.max(tickSize, lowerPrice - margin), tickSize);
            const upperExit = roundToTick(upperPrice + margin, tickSize);
            const cfg = makeConfig({
                symbol, lower: lowerPrice, upper: upperPrice, gridCount: gc, days, feeRate, tickSize,
                lotSize: specs.lotSize, minQty: specs.minQty, investment: cardInvestment, interval: INTERVAL,
                lowerExit, upperExit,
            });
            let r; try { r = runBacktest(candles, cfg); } catch (_) { continue; }
            if (r.metrics.closedReason === 'no_entry') continue;
            out.push({
                id: `${m.key}-${gc}`, strategy: m.strategy, boundaryMethod: m.method, gridCount: gc, gridMode: 'arithmetic', interval: INTERVAL,
                lowerPrice, upperPrice, widthPct: r8(((upperPrice - lowerPrice) / ((upperPrice + lowerPrice) / 2)) * 100),
                takeProfitEnabled: true, takeProfitPrice: upperExit, stopLossEnabled: true, stopLossPrice: lowerExit,
                lowerExit, upperExit, investment: cardInvestment,
                gridPnlPct: r.metrics.gridProfitPct, netPnlPct: r.metrics.netPnlPct,
                initialProfitPct: 0, floatingPnlPct: r8((r.metrics.floatingPnl / Math.max(1, cardInvestment)) * 100),
                buys: r.metrics.buys, sells: r.metrics.sells, feesPaid: r.metrics.feesPaid, closedReason: r.metrics.closedReason,
                profitPerStepPct: roundToTick(profitPerStepAfterFeesPct({ lower: lowerPrice, upper: upperPrice, gridCount: gc, gridMode: 'arithmetic', feeRate }), 0.01),
                days, rank: 0,
            });
        }
    }
    out.sort((x, y) => y.netPnlPct - x.netPnlPct || y.gridPnlPct - x.gridPnlPct || y.gridCount - x.gridCount);
    return out.map((p, i) => ({ ...p, rank: i + 1 }));
}

function normalizeDays(days) {
    const d = num(days, 14);
    return d <= 7 ? 7 : d <= 14 ? 14 : 30;
}

async function presetsFor(symbol, days = 14) {
    const sym = normalizeSymbol(symbol);
    const d = normalizeDays(days);
    const end = bucketEnd();
    const key = `${sym}|${d}|${end}`;
    const hit = cacheGet(_presetsCache, key, 120000);
    if (hit) return hit;
    const lookbackDays = Math.ceil(d * 2.8);
    const specs = await specsFor(sym);
    const [candles, lookback, ticker] = await Promise.all([
        fetchCandles(sym, d),
        fetchHourly(sym, end - lookbackDays * DAY_MS, end),
        forexData.getTicker(sym).catch(() => null),
    ]);
    const price = num(ticker?.price, 0) || candles[candles.length - 1].c;
    const feeRate = feeRateFor(price, specs);
    const bounds = fxBoundaryOpts(sym);
    const b = computeBoundaries(lookback, d, { ...bounds, centerPrice: price });
    const presets = buildPresets(candles, lookback, sym, d, specs, feeRate, { bounds, centerPrice: price });
    return cacheSet(_presetsCache, key, {
        ok: true, venue: 'oanda', symbol: sym, days: d, price, interval: INTERVAL,
        tickSize: specs.tickSize, lotSize: specs.lotSize, minQty: specs.minQty,
        feeRate, spreadPips: specs.spreadPips, pipSize: specs.pipSize,
        atrPct: r8((b.atrHalf / b.price) * 100), bbHalfPct: r8((b.bbHalf / b.price) * 100),
        exitMargin: r8(b.exitMargin),
        boundaries: { bb: b.bollingerBands, atr: b.atrBased, recentHighLow: b.recentHighLow }, presets,
    }, 80);
}

// ── Backtest modal API ──────────────────────────────────────────────────────
function normalizeBacktestBody(body = {}, specs) {
    const symbol = normalizeSymbol(body.symbol);
    const lowerPrice = num(body.lowerPrice, 0); const upperPrice = num(body.upperPrice, 0);
    if (!(lowerPrice > 0) || !(upperPrice > lowerPrice)) throw new Error('Grid range is invalid: lower price must be positive and below upper price.');
    const tickSize = specs.tickSize;
    const lower = roundToTick(lowerPrice, tickSize); const upper = roundToTick(upperPrice, tickSize);
    if (!(lower > 0) || !(upper > lower)) throw new Error('Grid range is invalid: lower price must be positive and below upper price.');
    const gridCount = Math.round(clamp(num(body.gridCount, 15), 2, 100));
    const gridMode = body.gridMode === 'geometric' ? 'geometric' : 'arithmetic';
    const investmentAmount = num(body.investmentAmount, 0);
    if (!(investmentAmount > 0)) throw new Error('Investment amount must be greater than 0.');
    const days = Math.round(clamp(num(body.days, 7), 1, 30));
    const BEH = new Set(['convert_quote', 'convert_base', 'cancel']);
    const takeProfitEnabled = body.takeProfitEnabled === true; const stopLossEnabled = body.stopLossEnabled === true;
    const takeProfitPrice = num(body.takeProfitPrice, 0); const stopLossPrice = num(body.stopLossPrice, 0);
    const direction = ['long', 'short', 'neutral'].includes(body.direction) ? body.direction : 'neutral';
    if (direction === 'short') {
        // Short grids profit when price falls: TP below the range, SL above it.
        if (takeProfitEnabled && !(takeProfitPrice > 0 && takeProfitPrice < lower)) throw new Error('For a short grid, take profit must be below the lower price.');
        if (stopLossEnabled && !(stopLossPrice > upper)) throw new Error('For a short grid, stop loss must be above the upper price.');
        if (takeProfitEnabled && stopLossEnabled && stopLossPrice <= takeProfitPrice) throw new Error('Stop loss must be above take profit.');
    } else {
        if (takeProfitEnabled && !(takeProfitPrice > upper)) throw new Error('Take profit price must be higher than the upper price.');
        if (stopLossEnabled && !(stopLossPrice > 0 && stopLossPrice < lower)) throw new Error('Stop loss price must be lower than the lower price.');
        if (takeProfitEnabled && stopLossEnabled && takeProfitPrice <= stopLossPrice) throw new Error('Take profit must be above stop loss.');
    }
    return {
        symbol, lowerPrice: lower, upperPrice: upper, gridCount, gridMode, investmentAmount, days, interval: INTERVAL,
        direction,
        tickSize, lotSize: specs.lotSize, minQty: specs.minQty,
        lowerExit: 0, upperExit: 0,
        feeRate: body.feeRate != null && Number.isFinite(Number(body.feeRate)) ? clamp(Number(body.feeRate), 0, 0.05) : 0,
        takeProfitEnabled, takeProfitPrice: takeProfitEnabled ? roundToTick(takeProfitPrice, tickSize) : 0,
        stopLossEnabled, stopLossPrice: stopLossEnabled ? roundToTick(stopLossPrice, tickSize) : 0,
        fundingMode: 'quote',
        behaviorOnTp: BEH.has(body.behaviorOnTp) ? body.behaviorOnTp : 'convert_quote',
        behaviorOnSl: BEH.has(body.behaviorOnSl) ? body.behaviorOnSl : 'convert_quote',
        behaviorOnAutoClose: BEH.has(body.behaviorOnAutoClose) ? body.behaviorOnAutoClose : 'convert_quote',
        trailingUp: body.trailingUp === true, trailingDown: body.trailingDown === true,
        autoCloseEnabled: body.autoCloseEnabled === true, autoCloseHours: clamp(num(body.autoCloseHours, 24), 1, 8760),
        curveEvery: 0,
    };
}

async function backtest(body = {}) {
    const symbol = normalizeSymbol(body.symbol);
    const specs = await specsFor(symbol);
    const cfg = normalizeBacktestBody(body, specs);
    const candles = await fetchCandles(symbol, cfg.days);
    if (!(cfg.feeRate > 0) && body.feeRate == null) cfg.feeRate = feeRateFor(candles[candles.length - 1].c, specs);
    cfg.symbol = symbol;
    const res = runBacktest(candles, cfg);
    return {
        ...res, venue: 'oanda', symbol, days: cfg.days, interval: INTERVAL,
        range: { lower: cfg.lowerPrice, upper: cfg.upperPrice }, gridCount: cfg.gridCount, gridMode: cfg.gridMode,
        direction: cfg.direction, investment: cfg.investmentAmount, orderQty: res.metrics.orderQty,
        takeProfitEnabled: cfg.takeProfitEnabled, stopLossEnabled: cfg.stopLossEnabled, feeRate: cfg.feeRate,
        tickSize: cfg.tickSize, lotSize: cfg.lotSize, minQty: cfg.minQty,
    };
}

// ── Grid picks (4 consecutive 7d windows, median Net PnL) ────────────────────
function median(arr) { const s = [...arr].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; }

async function picks(risk = 'medium') {
    const key = ['low', 'medium', 'high'].includes(risk) ? risk : 'medium';
    const hit = cacheGet(_picksCache, key, 180000);
    if (hit) return hit;
    const gridCount = key === 'low' ? 25 : key === 'high' ? 10 : 15;
    const scale = key === 'low' ? 0.65 : key === 'high' ? 1.3 : 1.0;
    const end = bucketEnd();
    const WINDOW = 7 * DAY_MS;
    const LOOKBACK = 14 * DAY_MS;

    const loadOne = async (sym) => {
        try {
            const [all, hourly, specs, ticker] = await Promise.all([
                fetchCandles(sym, 28),
                fetchHourly(sym, end - 28 * DAY_MS - LOOKBACK, end),
                specsFor(sym),
                forexData.getTicker(sym).catch(() => null),
            ]);
            const recent = all.filter((c) => c.t >= end - WINDOW);
            if (recent.length < 60) return null;
            const price = num(ticker?.price, 0) || recent[recent.length - 1].c;
            const tick = specs.tickSize;
            const feeRate = feeRateFor(price, specs);

            // Current suggested setup: volatility fit on the last 14 days, centred on live price.
            const liveLook = hourly.filter((c) => c.t >= end - LOOKBACK && c.t <= end);
            if (liveLook.length < 48) return null;
            const liveFit = fitHalf(liveLook, price, specs, gridCount, scale);
            const lowerPrice = roundToTick(Math.max(tick, price - liveFit.half), tick);
            const upperPrice = roundToTick(price + liveFit.half, tick);
            const margin = liveFit.raw.exitMargin;
            const lowerExit = roundToTick(Math.max(tick, lowerPrice - margin), tick);
            const upperExit = roundToTick(upperPrice + margin, tick);
            const pickInvestment = Math.max(1000, Math.ceil((gridCount * upperPrice * specs.minQty) / 100) * 100);

            // Walk-forward record: each completed 7-day window is tested with the
            // range that volatility fitted *before* that week began, centred on
            // that week's opening price. No window borrows today's range/price.
            const nets = []; const details = []; let total = 0;
            for (let w = 0; w < 4; w += 1) {
                const to = end - w * WINDOW; const from = to - WINDOW;
                const slice = all.filter((c) => c.t >= from && c.t < to);
                if (slice.length < 60) break;
                const look = hourly.filter((c) => c.t >= from - LOOKBACK && c.t < from);
                if (look.length < 48) break;
                const entryRef = num(slice[0].o, 0) || slice[0].c;
                const fit = fitHalf(look, entryRef, specs, gridCount, scale);
                const wLower = roundToTick(Math.max(tick, entryRef - fit.half), tick);
                const wUpper = roundToTick(entryRef + fit.half, tick);
                const wMargin = fit.raw.exitMargin;
                const wLowerExit = roundToTick(Math.max(tick, wLower - wMargin), tick);
                const wUpperExit = roundToTick(wUpper + wMargin, tick);
                const wFeeRate = feeRateFor(entryRef, specs);
                const wInvestment = Math.max(1000, Math.ceil((gridCount * wUpper * specs.minQty) / 100) * 100);
                const cfg = makeConfig({
                    symbol: sym, lower: wLower, upper: wUpper, gridCount, days: 7, feeRate: wFeeRate, tickSize: tick,
                    lotSize: specs.lotSize, minQty: specs.minQty, investment: wInvestment, interval: INTERVAL, lowerExit: wLowerExit, upperExit: wUpperExit,
                });
                let r; try { r = runBacktest(slice, cfg); } catch (_) { break; }
                total += 1;
                const v = r.metrics.closedReason === 'no_entry' ? 0 : r.metrics.netPnlPct;
                nets.push(roundToTick(v, 0.01));
                details.push({
                    from, to, entryPrice: entryRef, lowerPrice: wLower, upperPrice: wUpper, lowerExit: wLowerExit, upperExit: wUpperExit,
                    investment: wInvestment, netPnlPct: r.metrics.netPnlPct, gridProfitPct: r.metrics.gridProfitPct,
                    completedCycles: r.metrics.completedCycles, buys: r.metrics.buys, sells: r.metrics.sells, closedReason: r.metrics.closedReason,
                });
            }
            if (!nets.length) return null;
            return {
                symbol: sym, price, medianPnl: roundToTick(median(nets), 0.01), windowsHeld: nets.filter((v) => v > 0).length, windowsTotal: total,
                windowPnls: nets, windowDetails: details,
                risk: key, gridCount, gridMode: 'arithmetic', lowerPrice, upperPrice,
                widthPct: r8(((upperPrice - lowerPrice) / ((upperPrice + lowerPrice) / 2)) * 100),
                takeProfitEnabled: true, takeProfitPrice: upperExit, stopLossEnabled: true, stopLossPrice: lowerExit,
                lowerExit, upperExit, days: 7, interval: INTERVAL, investment: pickInvestment,
                gridPnlPct: roundToTick(details[0].gridProfitPct, 0.01), windowNet0: nets[0],
                riskPct: r8((liveFit.half / price) * 100), spreadPips: specs.spreadPips, feeRate,
            };
        } catch (_) { return null; }
    };

    const results = await Promise.all(FX_PICK_SYMBOLS.map(loadOne));
    const failed = [];
    results.forEach((r, i) => { if (!r) failed.push(i); });
    if (failed.length) {
        await new Promise((resolve) => setTimeout(resolve, 400));
        const retry = await Promise.all(failed.map((i) => loadOne(FX_PICK_SYMBOLS[i])));
        failed.forEach((idx, k) => { results[idx] = retry[k]; });
    }
    const clean = results.filter(Boolean).sort((a, b) => b.medianPnl - a.medianPnl).slice(0, 10);
    const value = { ok: true, venue: 'oanda', risk: key, picks: clean, periodDays: 7, windows: 4, interval: INTERVAL };
    if (!clean.length) throw new Error('Could not load forex candles for Grid picks right now. Try again in a moment.');
    if (clean.length === FX_PICK_SYMBOLS.length) cacheSet(_picksCache, key, value, 12);
    return value;
}

function clearCache() {
    _candleCache.clear(); _hourCache.clear(); _picksCache.clear(); _presetsCache.clear();
}

module.exports = {
    FX_PICK_SYMBOLS, GRID_COUNTS, INTERVAL,
    normalizeSymbol, specsFor, feeRateFor, computeLevels, computeBoundaries,
    runBacktest, backtest, presetsFor, buildPresets, picks, normalizeBacktestBody,
    fetchCandles, fetchHourly, normalizeDays, profitPerStepAfterFeesPct, clearCache, bucketEnd,
    _internal: { cacheGet, cacheSet },
};
