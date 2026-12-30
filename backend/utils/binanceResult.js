'use strict';

// BOT-66: Binance success payloads may include { code: 200 } (e.g. margin/leverage
// style endpoints). Only a missing/200 code is success; negative codes are errors.
function isBinanceErrorPayload(data) {
    if (!data || typeof data !== 'object' || data.code === undefined || data.code === null) return false;
    const code = Number(data.code);
    return !Number.isFinite(code) || code !== 200;
}

module.exports = { isBinanceErrorPayload };
