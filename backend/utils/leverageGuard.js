'use strict';
// BOT-19: leverage is an account/symbol-level setting, not a per-order
// parameter. Changing it under an open position moves that position's
// liquidation price, so every entry path must (a) refuse to change leverage
// while a position is open on the symbol at a different leverage, (b) respect
// the symbol's leverage bracket, and (c) serialize per account+symbol so
// concurrent entries cannot race the setting.

const crypto = require('crypto');

const _locks = new Map();
function withSymbolLock(key, fn) {
    const k = String(key);
    const prev = _locks.get(k) || Promise.resolve();
    const run = prev.catch(() => {}).then(fn);
    const tail = run.catch(() => {});
    _locks.set(k, tail);
    tail.finally(() => { if (_locks.get(k) === tail) _locks.delete(k); });
    return run;
}

// Lock key that never contains the raw API key.
function accountSymbolKey(apiKey, symbol) {
    const hash = crypto.createHash('sha256').update(String(apiKey || '')).digest('hex').slice(0, 16);
    return `lev:${hash}:${String(symbol || '').toUpperCase()}`;
}

function normalizeLeverage(leverage) {
    const value = Number(leverage);
    if (!Number.isFinite(value) || value < 1 || value > 125) {
        throw new Error(`Invalid leverage "${leverage}" — expected a number between 1 and 125.`);
    }
    return Math.round(value);
}

// Max initial leverage from a Binance leverageBracket payload. When a
// notional is known, the first bracket whose cap covers it applies;
// otherwise the most permissive (first) bracket is the symbol maximum.
function bracketMaxLeverage(payload, symbol, notional = 0) {
    const rows = Array.isArray(payload) ? payload : (payload ? [payload] : []);
    const row = rows.find((r) => String(r?.symbol || '').toUpperCase() === String(symbol || '').toUpperCase()) || rows[0];
    const brackets = Array.isArray(row?.brackets) ? row.brackets : [];
    let best = null;
    for (const b of brackets) {
        const lev = Number(b?.initialLeverage);
        if (!Number.isFinite(lev) || lev <= 0) continue;
        const cap = Number(b?.notionalCap);
        if (notional > 0 && Number.isFinite(cap) && cap > 0 && notional > cap) continue;
        if (best == null) best = lev;
        if (notional > 0) return lev; // first covering bracket wins
    }
    return best;
}

// Decide what a leverage request may do given the symbol's positionRisk rows.
// Returns { action: 'noop'|'set', leverage, marginType, currentLeverage } or
// throws when changing leverage would mutate an open position.
function planLeverageChange(rows, symbol, leverage) {
    const wanted = normalizeLeverage(leverage);
    const sym = String(symbol || '').toUpperCase();
    const mine = (Array.isArray(rows) ? rows : []).filter(
        (r) => String(r?.symbol || '').toUpperCase() === sym,
    );
    const open = mine.filter((r) => Number(r?.positionAmt) !== 0 && Number.isFinite(Number(r?.positionAmt)));
    const marginType = String((open[0] || mine[0])?.marginType || '').toLowerCase() || null;
    if (open.length) {
        const current = [...new Set(open.map((r) => Number(r.leverage)).filter((v) => Number.isFinite(v) && v > 0))];
        if (current.length === 1 && current[0] === wanted) {
            return { action: 'noop', leverage: wanted, currentLeverage: current[0], marginType, openPosition: true };
        }
        throw new Error(
            `Refusing to change ${sym} leverage to ${wanted}x: an open position already exists on this symbol `
            + `at ${current.length ? current.join('/') : 'unknown'}x, and changing leverage would move its liquidation price. `
            + 'Close the existing position first, or set the bot leverage to match it.',
        );
    }
    const currentLeverage = Number(mine[0]?.leverage) || null;
    if (currentLeverage === wanted) {
        return { action: 'noop', leverage: wanted, currentLeverage, marginType, openPosition: false };
    }
    return { action: 'set', leverage: wanted, currentLeverage, marginType, openPosition: false };
}

module.exports = { withSymbolLock, accountSymbolKey, normalizeLeverage, bracketMaxLeverage, planLeverageChange };
