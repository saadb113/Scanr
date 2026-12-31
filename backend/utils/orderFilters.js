'use strict';

// TERM-29/30/31: one shared pre-send exchange-filter validation + directional
// rounding used by bot engines (botBroker) AND the manual terminal/amend
// routes, so a manual order can never bypass checks a bot order must pass.
const binanceApi = require('../binance');

// Buy limits round DOWN, sell limits round UP (never worsen the intended
// level / cross the market); stops round toward the trigger side so they
// never fire later than intended (sell stop up, buy stop down).
function roundLimitPrice(price, tick, side) {
    return String(side).toLowerCase() === 'buy'
        ? binanceApi.roundDownToTick(price, tick)
        : binanceApi.roundUpToTick(price, tick);
}
function roundStopPrice(price, tick, side) {
    return String(side).toLowerCase() === 'sell'
        ? binanceApi.roundUpToTick(price, tick)
        : binanceApi.roundDownToTick(price, tick);
}
// Protection legs for a position: long SL is a sell stop (round up), long TP
// a sell limit (round up); short legs round down. Either way the rounded
// trigger never moves away from the market past the intended level.
function roundProtectionPrice(price, tick, positionSide) {
    const s = String(positionSide || '').toLowerCase();
    return (s === 'buy' || s === 'long')
        ? binanceApi.roundUpToTick(price, tick)
        : binanceApi.roundDownToTick(price, tick);
}

function validateOrderFilters({ filters = {}, qty, price = 0, referencePrice = 0, symbol = '', market = false, requireNotionalPrice = false } = {}) {
    const q = Number(qty) || 0;
    const px = Number(price) || 0;
    if (!(q > 0)) throw new Error(`Order quantity must be greater than zero for ${symbol}.`);
    const minQty = market && Number(filters.marketMinQty) > 0 ? Number(filters.marketMinQty) : Number(filters.minQty) || 0;
    const maxQty = market && Number(filters.marketMaxQty) > 0 ? Number(filters.marketMaxQty) : Number(filters.maxQty) || 0;
    if (minQty > 0 && q < minQty - 1e-12) throw new Error(`Order quantity ${q} is below the minimum quantity (minQty ${minQty}) for ${symbol}.`);
    if (maxQty > 0 && q > maxQty + 1e-12) throw new Error(`Order quantity ${q} exceeds the maximum quantity (maxQty ${maxQty}) for ${symbol}.`);
    // Notional is checked against the limit price, or the reference (mark /
    // ticker) price for market orders — futures min-notional included.
    const notionalPx = px > 0 ? px : (Number(referencePrice) || 0);
    if (Number(filters.minNotional) > 0 && (px > 0 || requireNotionalPrice)) {
        if (!(notionalPx > 0)) {
            throw new Error(`Could not read a price to validate the minimum notional for ${symbol} — order was not sent.`);
        }
        if (q * notionalPx < Number(filters.minNotional) - 1e-9) {
            throw new Error(`Order value ${q * notionalPx} is below the minimum notional (minNotional ${filters.minNotional}) for ${symbol}. Increase the order size.`);
        }
    }
    if (px > 0) {
        if (Number(filters.minPrice) > 0 && px < Number(filters.minPrice)) throw new Error(`Order price ${px} is below the minimum price (minPrice ${filters.minPrice}) for ${symbol}.`);
        if (Number(filters.maxPrice) > 0 && px > Number(filters.maxPrice)) throw new Error(`Order price ${px} exceeds the maximum price (maxPrice ${filters.maxPrice}) for ${symbol}.`);
        const ref = Number(referencePrice) || 0;
        if (ref > 0 && (Number(filters.percentPriceMultiplierUp) > 0 || Number(filters.percentPriceMultiplierDown) > 0)) {
            const up = Number(filters.percentPriceMultiplierUp) > 0 ? ref * Number(filters.percentPriceMultiplierUp) : Infinity;
            const down = Number(filters.percentPriceMultiplierDown) > 0 ? ref * Number(filters.percentPriceMultiplierDown) : 0;
            if (px > up || px < down) {
                throw new Error(`Order price ${px} is outside the percent-price band (${down} – ${up}) around the reference price ${ref} for ${symbol}.`);
            }
        }
    }
    return true;
}

// Percent-price needs a reference price; only fetch one when the symbol
// actually carries the filter, and fail closed if it cannot be read.
async function percentPriceReference(filters, fetchPrice) {
    if (!(Number(filters.percentPriceMultiplierUp) > 0 || Number(filters.percentPriceMultiplierDown) > 0)) return 0;
    const ref = Number(await fetchPrice()) || 0;
    if (!(ref > 0)) throw new Error('Could not read a reference price to validate the percent-price filter — order was not sent.');
    return ref;
}

module.exports = { roundLimitPrice, roundStopPrice, roundProtectionPrice, validateOrderFilters, percentPriceReference };
