'use strict';

// Forex (OANDA) sizing, pip and protection math. Kept pure so the live bot,
// backtest engine and tests use exactly the same calculations.
//
// Conventions:
// - OANDA trades in UNITS, not lots. 1 standard lot = 100,000 units.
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

function pipSizeFor(instrument) {
    const p = num(instrument?.pipSize, 0);
    return p > 0 ? p : 0.0001;
}

function lotStepFor(instrument) {
    const step = num(instrument?.lotStep, 1);
    return step > 0 ? step : 1;
}

function marginRateFor(instrument) {
    const direct = num(instrument?.marginRate, 0);
    if (direct > 0) return direct;
    const lev = num(instrument?.maxLeverage, 0);
    return lev > 0 ? 1 / lev : 0.02;
}

function isBuySide(side) {
    const s = String(side || '').toLowerCase();
    return s === 'buy' || s === 'long';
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
    return pipSizeFor(instrument) * num(units) * num(quoteToAccountRate, 1);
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
        units = Math.min(units, marginCapUnits);
    } else {
        const marginAmount = sizeType === 'fixed_usdt' ? value : (balance * value / 100);
        if (!(marginAmount > 0) || !(baseRate > 0)) return { units: 0 };
        const usableMargin = balance > 0 ? Math.min(marginAmount, balance) : marginAmount;
        units = usableMargin / (marginRate * baseRate);
    }

    units = roundUnits(units, instrument);
    if (!(units > 0)) return { units: 0 };
    const marginRequired = units * baseRate * marginRate;
    const stopDistancePips = stopDistance > 0 ? stopDistance / pipSize : null;
    return { units, marginRequired, riskAmount, stopDistancePips };
}

// Resolve absolute SL/TP prices for ENTER_POSITION on forex.
function resolveForexProtection({ side, price, atr = 0, entryBlock, units, quoteToAccountRate = 1 }) {
    const p = entryBlock?.params || {};
    const buy = isBuySide(side);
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
    } else if (stopMode === 'percent' || p.sizeType === 'risk_pct') {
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

    const sl = slDist != null ? (buy ? entry - slDist : entry + slDist) : null;
    const tp = tpDist != null ? (buy ? entry + tpDist : entry - tpDist) : null;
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
    return num(units) * rate * marginRateFor(instrument);
}

function estimateForexPnl({ side, entryPrice, exitPrice, units, quoteToAccountRate = 1 }) {
    const dir = isBuySide(side) ? 1 : -1;
    return (num(exitPrice) - num(entryPrice)) * num(units) * dir * num(quoteToAccountRate, 1);
}

function pipsBetween(a, b, instrument) {
    return Math.abs(num(a) - num(b)) / pipSizeFor(instrument);
}

module.exports = {
    pipSizeFor,
    lotStepFor,
    marginRateFor,
    isBuySide,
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
