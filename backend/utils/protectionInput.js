'use strict';

// Shared SL/TP request parsing for every terminal venue [TERM-12, TERM-13, SYS-31, DASH-06].
//   absent / blank string   → keep the current value
//   null / clearSl/clearTp  → explicitly remove that leg
//   positive finite number  → set it
// Anything else (negative, NaN, zero, garbage) is rejected — never treated as "clear".
function parseProtectionField(body, name, clearFlagName) {
    if (body && body[clearFlagName] === true) return { mode: 'clear', value: 0 };
    if (!body || !Object.prototype.hasOwnProperty.call(body, name)) return { mode: 'keep', value: null };
    const raw = body[name];
    if (raw === null) return { mode: 'clear', value: 0 };
    if (typeof raw === 'string' && raw.trim() === '') return { mode: 'keep', value: null };
    if (typeof raw === 'boolean' || raw === '') throw new Error(`${name === 'sl' ? 'Stop-loss' : 'Take-profit'} must be a positive number (or left blank to keep the current one).`);
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) throw new Error(`${name === 'sl' ? 'Stop-loss' : 'Take-profit'} must be a positive number (or left blank to keep the current one).`);
    return { mode: 'set', value: n };
}

function parseProtectionBody(body) {
    const sl = parseProtectionField(body, 'sl', 'clearSl');
    const tp = parseProtectionField(body, 'tp', 'clearTp');
    if (sl.mode === 'keep' && tp.mode === 'keep') {
        const err = new Error('Enter a stop loss or take profit price, or explicitly clear one.');
        err.status = 400;
        throw err;
    }
    return { sl, tp };
}

module.exports = { parseProtectionField, parseProtectionBody };
