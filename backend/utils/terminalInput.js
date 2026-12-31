'use strict';

// TERM-09: strict allow-list parsing for order-entry input across venues.
// Unknown sides / order types / margin modes are REJECTED with a clear error —
// never coerced to a default (an unknown side must never silently become a BUY,
// or a typo'd order type become a MARKET order).

function norm(value) { return String(value == null ? '' : value).trim().toLowerCase(); }

function parseEnum(value, table, label) {
    const raw = norm(value);
    if (raw) {
        for (const [canonical, aliases] of table) {
            if ([canonical, ...(aliases || [])].some((a) => String(a).toLowerCase() === raw)) return canonical;
        }
    }
    throw new Error(`Invalid ${label} "${value == null ? '' : String(value)}". Allowed: ${table.map(([c]) => c).join(', ')}.`);
}

const SIDE_TABLE = [['Buy', ['buy', 'long']], ['Sell', ['sell', 'short']]];
const TYPE_TABLE = [['Market', ['market']], ['Limit', ['limit']]];
const MARGIN_TABLE = [['ISOLATED', ['isolated']], ['CROSS', ['cross', 'crossed']]];
const MARKET_TABLE = [['spot', ['spot']], ['futures', ['futures', 'future']]];

const parseOrderSide = (value) => parseEnum(value, SIDE_TABLE, 'order side'); // 'Buy' | 'Sell'
const parseOrderType = (value) => parseEnum(value, TYPE_TABLE, 'order type'); // 'Market' | 'Limit'
const parseMarginMode = (value) => parseEnum(value, MARGIN_TABLE, 'margin mode'); // 'ISOLATED' | 'CROSS'
const parseMarket = (value) => parseEnum(value, MARKET_TABLE, 'market'); // 'spot' | 'futures'

// Optional SL/TP: absent / blank = 0 (off); otherwise a finite number >= 0.
// Negative or non-numeric values are rejected instead of silently ignored.
function parseProtectionValue(value, label = 'Stop loss / take profit') {
    if (value === undefined || value === null || value === '') return 0;
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0) throw new Error(`${label} must be zero (off) or a positive number.`);
    return n;
}

// Binance terminal order body (futures or spot).
function parseTerminalOrderInput(body = {}) {
    const symbol = String(body.symbol || '').trim().toUpperCase();
    if (!symbol) throw new Error('Symbol is required.');
    const sideLabel = parseOrderSide(body.side);
    const orderTypeLabel = parseOrderType(body.orderType);
    const qty = Number(body.qty);
    if (!Number.isFinite(qty) || !(qty > 0)) throw new Error('Quantity must be a positive number.');
    const price = (body.price === undefined || body.price === null || body.price === '') ? 0 : Number(body.price);
    if (!Number.isFinite(price) || price < 0) throw new Error('Price must be a positive number.');
    if (orderTypeLabel === 'Limit' && !(price > 0)) throw new Error('Limit price is required.');
    // TERM-10: absent leverage/marginMode means "do not touch the venue
    // setting" (null), never a default that mutates the account on every entry.
    let leverage = null;
    if (body.leverage !== undefined && body.leverage !== null && body.leverage !== '') {
        const rawLev = Number(body.leverage);
        if (!Number.isFinite(rawLev) || rawLev < 1 || rawLev > 125) throw new Error('Leverage must be between 1 and 125.');
        leverage = Math.max(1, Math.min(125, Math.round(rawLev)));
    }
    const marginMode = (body.marginMode === undefined || body.marginMode === null || body.marginMode === '')
        ? null
        : parseMarginMode(body.marginMode);
    const sl = parseProtectionValue(body.sl, 'Stop loss');
    const tp = parseProtectionValue(body.tp, 'Take profit');
    const market = (body.market !== undefined && body.market !== null && body.market !== '')
        ? parseMarket(body.market)
        : (String(body.category || '').toLowerCase() === 'spot' ? 'spot' : 'futures');
    return {
        symbol,
        side: sideLabel === 'Sell' ? 'SELL' : 'BUY',
        sideLabel,
        orderType: orderTypeLabel === 'Limit' ? 'LIMIT' : 'MARKET',
        orderTypeLabel,
        qty, price, leverage, marginMode, sl, tp, market,
    };
}

module.exports = {
    parseOrderSide, parseOrderType, parseMarginMode, parseMarket, parseProtectionValue, parseTerminalOrderInput,
};
