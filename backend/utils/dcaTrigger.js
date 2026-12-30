'use strict';

// Entry-trigger configuration for dedicated DCA bots.
//   immediate -> open a deal as soon as the bot is idle (the original behaviour)
//   indicator -> wait until the configured indicator condition(s) become true
// Conditions are Strategy-Builder style blocks ({ id, type, params }) so the
// same indicator engine evaluates them. Conditions are combined with AND and
// are edge-triggered by the DCA engine (false -> true only).

const TRIGGER_TIMEFRAMES = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '1d'];
const TIMEFRAME_MS = {
    '1m': 60000, '3m': 180000, '5m': 300000, '15m': 900000, '30m': 1800000,
    '1h': 3600000, '2h': 7200000, '4h': 14400000, '1d': 86400000,
};
const MAX_CONDITIONS = 12;
const CUSTOM_RE = /^CUSTOM:[a-f0-9]{24}$/i;
const SMC_RE = /^SMC_[A-Z0-9_]+$/;

// Built-in blocks that evaluateBlockInternal can evaluate as a standalone condition.
const ALLOWED_TYPES = new Set([
    'RSI', 'RSI_CROSS', 'MACD_CROSS', 'MACD_HIST', 'EMA_CROSS', 'MA_CROSS', 'PRICE_EMA', 'PRICE_MA',
    'BB', 'DONCHIAN', 'VOLUME_SPIKE', 'ATR', 'STOCHASTIC', 'ADX', 'DMI', 'SUPERTREND', 'ICHIMOKU',
    'VWAP', 'STOCH_RSI', 'CCI', 'WILLIAMS_R', 'MFI', 'OBV', 'PSAR', 'CANDLE_PATTERN',
    'NEAR_SUPPORT', 'NEAR_RESISTANCE', 'HIGHER_HIGH', 'LOWER_LOW',
    'TREND_4H', 'TREND_1H', 'TREND_MTF', 'TREND_ALIGN',
]);

function sanitizeParams(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    for (const [key, value] of Object.entries(raw)) {
        if (!/^[a-zA-Z0-9_]{1,40}$/.test(key)) continue;
        if (typeof value === 'number') { if (Number.isFinite(value)) out[key] = value; }
        else if (typeof value === 'boolean') out[key] = value;
        else if (typeof value === 'string') out[key] = value.trim().slice(0, 80);
    }
    return out;
}

function normalizeEntryTriggerConfig(body = {}) {
    const mode = body.entryTrigger === 'indicator' ? 'indicator' : 'immediate';
    if (mode === 'immediate') {
        return { entryTrigger: 'immediate', entryTimeframe: '15m', entryConditions: [] };
    }
    const requestedTf = String(body.entryTimeframe || '15m').trim();
    const entryTimeframe = TRIGGER_TIMEFRAMES.includes(requestedTf) ? requestedTf : '15m';
    const raw = Array.isArray(body.entryConditions) ? body.entryConditions : [];
    if (!raw.length) throw new Error('Choose at least one indicator condition, or switch the entry trigger to Immediate.');
    if (raw.length > MAX_CONDITIONS) throw new Error(`A maximum of ${MAX_CONDITIONS} entry conditions is supported.`);
    const entryConditions = raw.map((cond, index) => {
        if (!cond || typeof cond !== 'object') throw new Error(`Condition ${index + 1} is invalid.`);
        const type = String(cond.type || '').trim();
        const supported = ALLOWED_TYPES.has(type) || CUSTOM_RE.test(type) || SMC_RE.test(type);
        if (!supported) throw new Error(`Condition ${index + 1}: "${type || 'unknown'}" is not a supported entry indicator.`);
        return {
            id: String(cond.id || `cond_${index + 1}`).slice(0, 60),
            type: type.slice(0, 60),
            params: sanitizeParams(cond.params),
            label: String(cond.label || '').trim().slice(0, 80),
            summary: String(cond.summary || '').trim().slice(0, 160),
        };
    });
    return { entryTrigger: 'indicator', entryTimeframe, entryConditions };
}

function customIndicatorIdsFromConditions(conditions = []) {
    const ids = new Set();
    for (const cond of conditions || []) {
        const type = String(cond?.type || '');
        if (CUSTOM_RE.test(type)) ids.add(type.slice('CUSTOM:'.length).toLowerCase());
    }
    return [...ids];
}

function triggerTimeframeMs(timeframe) {
    return TIMEFRAME_MS[String(timeframe || '')] || TIMEFRAME_MS['15m'];
}

// Open time (ms) of the candle currently forming. When this value changes a
// new candle has closed and the indicator condition is re-evaluated.
function currentTriggerCandleOpenTs(nowMs, timeframe) {
    const ms = triggerTimeframeMs(timeframe);
    return Math.floor(Number(nowMs || Date.now()) / ms) * ms;
}

// DCA-10: how long a queued entry signal stays valid — until the end of the candle
// bucket in which it fired, plus a short grace period (default 1 minute).
const SIGNAL_GRACE_MS = 60 * 1000;
function pendingSignalExpiry(candleOpenTs, timeframe, graceMs = SIGNAL_GRACE_MS) {
    return Number(candleOpenTs) + triggerTimeframeMs(timeframe) + Math.max(0, Number(graceMs) || 0);
}

module.exports = {
    TRIGGER_TIMEFRAMES,
    TIMEFRAME_MS,
    ALLOWED_TYPES,
    MAX_CONDITIONS,
    CUSTOM_RE,
    normalizeEntryTriggerConfig,
    customIndicatorIdsFromConditions,
    triggerTimeframeMs,
    currentTriggerCandleOpenTs,
    pendingSignalExpiry,
    SIGNAL_GRACE_MS,
};
