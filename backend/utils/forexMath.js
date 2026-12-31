'use strict';

// Forex (OANDA) sizing, pip and protection math. Kept pure so the live bot,
// backtest engine and tests use exactly the same calculations.
//
// Conventions:
// - OANDA trades in UNITS, not lots. 1 standard FX lot = 100,000 units, but
//   metals differ (XAU 100, XAG 5000) — always use instrument.contractSize (TERM-19).
// - `price` is the quote-currency price of one unit of base (EUR_USD = 1.08 USD per EUR).
// - `quoteToAccountRate` converts one unit of the quote currency into the account
//   currency (e.g. USD_JPY on a USD account: 1 JPY = 1/USDJPY USD).
// - `units` are always positive; direction is carried separately by side.

function num(value, fallback = 0) {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
}

function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

// TERM-19: lots -> units via the instrument's contract size. Returns null when
// the contract size is unknown so callers reject instead of assuming 100000.
function contractSizeFor(instrument) {
    const cs = num(instrument?.contractSize, 0);
    return cs > 0 ? cs : null;
}
function lotsToUnits(lots, instrument) {
    const cs = contractSizeFor(instrument);
    const l = num(lots, NaN);
    if (cs == null || !Number.isFinite(l)) return null;
    return l * cs;
}

function pipSizeFor(instrument) {
    // TERM-32: fail closed — a default 0.0001 is wrong for JPY (0.01) and
    // metals (XAU 0.1) by orders of magnitude. Unknown pip size is null.
    const p = num(instrument?.pipSize, 0);
    return p > 0 ? p : null;
}

function lotStepFor(instrument) {
    const step = num(instrument?.lotStep, 1);
    return step > 0 ? step : 1;
}

function marginRateFor(instrument) {
    const direct = num(instrument?.marginRate, 0);
    if (direct > 0) return direct;
    const lev = num(instrument?.maxLeverage, 0);
    return lev > 0 ? 1 / lev : null; // TERM-32: never invent 0.02
}

function isBuySide(side) {
    const s = String(side || '').toLowerCase();
    return s === 'buy' || s === 'long';
}
// TERM-32: strict side — garbage is neither buy nor sell, never short.
function parseSide(side) {
    const s = String(side || '').toLowerCase();
    if (s === 'buy' || s === 'long') return 'buy';
    if (s === 'sell' || s === 'short') return 'sell';
    return null;
}

// Price of one unit of base expressed in the account currency.
function baseToAccountRate({ price, base, quote, accountCurrency, quoteToAccountRate = 1 }) {
    const acct = String(accountCurrency || 'USD').toUpperCase();
    const b = String(base || '').toUpperCase();
    const q = String(quote || '').toUpperCase();
    if (b === acct) return 1;
    if (q === acct) return num(price);
    return num(price) * num(quoteToAccountRate, 1);
}

// Convert one unit of quote currency into account currency, when possible
// from the pair itself. Returns null if a third-currency conversion is needed.
function selfQuoteToAccountRate({ base, quote, accountCurrency, price }) {
    const acct = String(accountCurrency || 'USD').toUpperCase();
    const b = String(base || '').toUpperCase();
    const q = String(quote || '').toUpperCase();
    if (q === acct) return 1;
    if (b === acct && num(price) > 0) return 1 / num(price);
    return null;
}

function roundUnits(value, instrument) {
    const step = lotStepFor(instrument);
    const minSize = Math.max(0, num(instrument?.minSize, 0));
    // Avoid binary floating point surprises (e.g. 999.999999 -> 999).
    const steps = Math.floor((num(value) + 1e-9) / step);
    let units = steps * step;
    if (units < minSize) return 0;
    // OANDA trade units are whole numbers for FX; keep decimals only if a
    // synced instrument explicitly allows fractional units.
    if (Number.isInteger(step) && Math.abs(step - 1) < 1e-9) units = Math.floor(units);
    return Number(units.toFixed(Math.min(8, Math.max(0, String(step).split('.')[1]?.length || 0))));
}

function pipValueAccount({ instrument, units = 1, quoteToAccountRate = 1 }) {
    const pip = pipSizeFor(instrument);
    return pip == null ? null : pip * num(units) * num(quoteToAccountRate, 1);
}

// Size a forex order from an ENTER_POSITION block.
// Returns { units, marginRequired, riskAmount?, stopDistancePips? }.
function calculateForexPositionSize({
    entryBlock,
    price,
    atr = 0,
    balance = 0,
    instrument,
    accountCurrency = 'USD',
    quoteToAccountRate = 1,
}) {
    const p = entryBlock?.params || {};
    const priceNum = num(price);
    if (!(priceNum > 0) || !instrument) return { units: 0 };
    const sizeType = p.sizeType || 'pct_capital';
    const value = Math.max(0, num(p.sizeValue, 0));
    const pipSize = pipSizeFor(instrument);
    const marginRate = marginRateFor(instrument);
    if (marginRate == null) return { units: 0, error: 'instrument margin rate unknown' };
    const baseRate = baseToAccountRate({
        price: priceNum,
        base: instrument.base,
        quote: instrument.quote,
        accountCurrency,
        quoteToAccountRate,
    });
    const atrMult = clamp(num(p.atrMult, 2) || 2, 0.1, 100);
    const slPct = clamp(num(p.slPct, 1) || 1, 0.01, 50);
    const stopMode = p.stopMode || 'pnl';
    // TERM-32: risk_pct sizing and a fixed-PnL stop are two different risk
    // specifications. Sizing from slPct while placing an slPnl stop made
    // sized risk != placed-stop risk, so fail closed until one is chosen.
    if (sizeType === 'risk_pct' && stopMode === 'pnl' && num(p.slPnl, 0) > 0) {
        return { units: 0, error: 'risk_pct sizing conflicts with fixed-PnL stop; choose percent/ATR stop or fixed-PnL sizing' };
    }
    const stopDistance = stopMode === 'atr' ? num(atr) * atrMult : priceNum * slPct / 100;
    let units = 0;
    let riskAmount = null;

    if (sizeType === 'risk_pct') {
        if (!(balance > 0) || !(value > 0) || !(stopDistance > 0)) return { units: 0 };
        riskAmount = balance * value / 100;
        const perUnitRisk = stopDistance * num(quoteToAccountRate, 1);
        if (!(perUnitRisk > 0)) return { units: 0 };
        units = riskAmount / perUnitRisk;
        const marginCapUnits = balance / (marginRate * (baseRate || priceNum));
        if (units > marginCapUnits) {
            units = marginCapUnits;
            // TERM-32: capped size risks less — report the actual risk, not
            // the requested amount.
            riskAmount = units * perUnitRisk;
        }
    } else {
        const marginAmount = sizeType === 'fixed_usdt' ? value : (balance * value / 100);
        if (!(marginAmount > 0) || !(baseRate > 0)) return { units: 0 };
        const usableMargin = balance > 0 ? Math.min(marginAmount, balance) : marginAmount;
        units = usableMargin / (marginRate * baseRate);
    }

    units = roundUnits(units, instrument);
    if (!(units > 0)) return { units: 0 };
    const marginRequired = units * baseRate * marginRate;
    const stopDistancePips = stopDistance > 0 && pipSize ? stopDistance / pipSize : null;
    return { units, marginRequired, riskAmount, stopDistancePips };
}

// Resolve absolute SL/TP prices for ENTER_POSITION on forex.
function resolveForexProtection({ side, price, atr = 0, entryBlock, units, quoteToAccountRate = 1 }) {
    const p = entryBlock?.params || {};
    const parsed = parseSide(side);
    if (!parsed) return { sl: null, tp: null, slDist: null, tpDist: null, error: 'invalid side' };
    const buy = parsed === 'buy';
    const entry = num(price);
    if (!(entry > 0)) return { sl: null, tp: null, slDist: null, tpDist: null };

    const stopMode = p.stopMode || 'pnl';
    const tpMode = p.tpMode || 'pnl';
    const atrMult = clamp(num(p.atrMult, 2) || 2, 0.1, 100);
    const slPct = clamp(num(p.slPct, 1) || 1, 0.01, 50);
    const tpAtrMult = clamp(num(p.tpAtrMult, 2) || 2, 0.1, 100);
    const tpRr = clamp(num(p.tpRr, 2) || 2, 0.1, 100);
    const qty = num(units);
    const rate = num(quoteToAccountRate, 1) || 1;

    let slDist = null;
    if (stopMode === 'atr') {
        if (atr > 0) slDist = atr * atrMult;
    } else if (stopMode === 'percent') {
        slDist = entry * slPct / 100;
    } else if (stopMode === 'pnl' && p.sizeType === 'risk_pct' && num(p.slPnl, 0) > 0 && qty > 0) {
        // TERM-32: calculateForexPositionSize rejects this conflicting combo;
        // keep protection resolution deterministic for direct callers.
        slDist = Math.max(0, num(p.slPnl, 0)) / (qty * rate);
    } else if (p.sizeType === 'risk_pct') {
        slDist = entry * slPct / 100;
    } else {
        const slAmount = Math.max(0, num(p.slPnl, 0));
        slDist = qty > 0 && slAmount > 0 ? slAmount / (qty * rate) : null;
    }

    let tpDist = null;
    if (tpMode === 'rr') {
        if (slDist != null) tpDist = slDist * tpRr;
    } else if (tpMode === 'atr') {
        if (atr > 0) tpDist = atr * tpAtrMult;
    } else {
        const tpAmount = Math.max(0, num(p.tpPnl, 0));
        tpDist = qty > 0 && tpAmount > 0 ? tpAmount / (qty * rate) : null;
    }

    let sl = slDist != null ? (buy ? entry - slDist : entry + slDist) : null;
    let tp = tpDist != null ? (buy ? entry + tpDist : entry - tpDist) : null;
    // TERM-32: non-positive protection is invalid, never placed.
    if (sl != null && !(sl > 0)) { sl = null; slDist = null; }
    if (tp != null && !(tp > 0)) { tp = null; tpDist = null; }
    return { sl, tp, slDist, tpDist };
}

function estimateForexMargin({ units, price, instrument, accountCurrency = 'USD', quoteToAccountRate = 1 }) {
    if (!instrument) return 0;
    const rate = baseToAccountRate({
        price,
        base: instrument.base,
        quote: instrument.quote,
        accountCurrency,
        quoteToAccountRate,
    });
    const mr = marginRateFor(instrument);
    return mr == null ? 0 : num(units) * rate * mr;
}

function estimateForexPnl({ side, entryPrice, exitPrice, units, quoteToAccountRate = 1 }) {
    const parsed = parseSide(side);
    if (!parsed) return 0;
    const dir = parsed === 'buy' ? 1 : -1;
    return (num(exitPrice) - num(entryPrice)) * num(units) * dir * num(quoteToAccountRate, 1);
}

function pipsBetween(a, b, instrument) {
    const pip = pipSizeFor(instrument);
    return pip == null ? null : Math.abs(num(a) - num(b)) / pip;
}

module.exports = {
    contractSizeFor, lotsToUnits,
    pipSizeFor,
    lotStepFor,
    marginRateFor,
    isBuySide,
    parseSide,
    baseToAccountRate,
    selfQuoteToAccountRate,
    roundUnits,
    pipValueAccount,
    calculateForexPositionSize,
    resolveForexProtection,
    estimateForexMargin,
    estimateForexPnl,
    pipsBetween,
    clamp,
};
