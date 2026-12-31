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
// Known SMC blocks only — an arbitrary SMC_* string would pass a loose regex and
// then evaluate false forever in production (DCA-11).
const SMC_TYPES = new Set([
    'SMC_FVG_PRICE', 'SMC_FVG_MITIGATED', 'SMC_FVG_COUNT', 'SMC_PRICE_IN_OB', 'SMC_OB_MITIGATED',
    'SMC_OB_CONFIRMED', 'SMC_BOS', 'SMC_CHOCH', 'SMC_STRUCTURE_BIAS', 'SMC_LIQUIDITY_SWEEP', 'SMC_PREMIUM_DISCOUNT',
]);
// TRADINGVIEW_SIGNAL is intentionally NOT accepted for DCA triggers: the DCA trigger
// evaluator has no external-signal plumbing, so such a block could never fire. It is
// rejected at create/edit with a clear message instead of silently never triggering.
const UNSUPPORTED_REASON = {
    TRADINGVIEW_SIGNAL: 'TradingView signal blocks cannot trigger a DCA bot. Use an indicator condition instead.',
};

// Built-in blocks that evaluateBlockInternal can evaluate as a standalone condition.
const ALLOWED_TYPES = new Set([
    'RSI', 'RSI_CROSS', 'MACD_CROSS', 'MACD_HIST', 'EMA_CROSS', 'MA_CROSS', 'PRICE_EMA', 'PRICE_MA',
    'BB', 'DONCHIAN', 'VOLUME_SPIKE', 'ATR', 'STOCHASTIC', 'ADX', 'DMI', 'SUPERTREND', 'ICHIMOKU',
    'VWAP', 'STOCH_RSI', 'CCI', 'WILLIAMS_R', 'MFI', 'OBV', 'PSAR', 'CANDLE_PATTERN',
    'NEAR_SUPPORT', 'NEAR_RESISTANCE', 'HIGHER_HIGH', 'LOWER_LOW',
    'TREND_4H', 'TREND_1H', 'TREND_MTF', 'TREND_ALIGN',
]);

// DCA-41: per-type param allowlist. Unknown keys are REJECTED (a typo'd
// param must not silently store a condition that evaluates differently),
// values are typed, and summaries are generated server-side.
const PARAM_KEYS = new Set(['period','length','len','fast','slow','signal','rsiPeriod','emaPeriod','smaPeriod','atrPeriod','lookback','window','k','d','stdDev','stddev','multiplier','mult','deviation','pct','tolerance','threshold','proximity','percent','value','operator','mode','direction','timeframe','source','level','zone','pattern','side','min','max','above','below','cross','state','confirm','bars','offset','shift','output','band','anchor','session','day','hour','minute','start','end','tz','timezone','compareTo','reference','field','aggregation','condition','maType','fastPeriod','slowPeriod','strength','alignment','bias','confirmBars','count','dPeriod','days','endHour','endMinute','equilibriumBand','fillPct','impulseMult','kPeriod','kijun','maxAge','minGap','minGapMode','mitigationMode','senkouB','signalPeriod','startHour','startMinute','step','stochPeriod','tenkan','tfA','tfB','vwapType']);
function sanitizeParams(raw, type = '') {
    const out = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    for (const [key, value] of Object.entries(raw)) {
        if (!PARAM_KEYS.has(key)) throw new Error(`${type || 'Condition'}: unknown parameter "${key}". Remove it or check the spelling.`);
        if (typeof value === 'number') { if (!Number.isFinite(value)) throw new Error(`${type}: parameter "${key}" must be a finite number.`); out[key] = value; }
        else if (typeof value === 'boolean') out[key] = value;
        else if (typeof value === 'string') out[key] = value.trim().slice(0, 80);
        else throw new Error(`${type}: parameter "${key}" has an unsupported value type.`);
    }
    return out;
}
function summarizeCondition(type, params) {
    const parts = Object.entries(params || {}).map(([k, v]) => `${k}=${v}`);
    return `${type}${parts.length ? ` (${parts.join(', ')})` : ''}`.slice(0, 160);
}

// DCA-11: basic parameter range validation so a negative/huge period or nonsense
// threshold is rejected at create/edit instead of silently never firing.
function validateTriggerParams(type, params) {
    const bad = (msg) => { throw new Error(`${type}: ${msg}`); };
    for (const [key, value] of Object.entries(params || {})) {
        if (typeof value !== 'number') continue;
        if (/^(period|length|len|fast|slow|signal|rsiPeriod|emaPeriod|smaPeriod|atrPeriod|lookback|window|k|d)$/i.test(key)) {
            if (!(Number.isFinite(value) && value >= 1 && value <= 5000)) bad(`${key} must be between 1 and 5000.`);
        }
        if (/^(stdDev|stddev|multiplier|mult|deviation|mult)$/i.test(key)) {
            if (!(Number.isFinite(value) && value > 0 && value <= 100)) bad(`${key} must be greater than 0 and at most 100.`);
        }
        if (/^(pct|tolerance|threshold|proximity|percent)$/i.test(key)) {
            if (!(Number.isFinite(value) && value >= 0 && value <= 1000)) bad(`${key} must be between 0 and 1000.`);
        }
        if (key === 'value' && (type === 'RSI' || type === 'STOCHASTIC' || type === 'STOCH_RSI' || type === 'MFI' || key === 'value')) {
            if (!(Number.isFinite(value) && value >= -1e9 && value <= 1e9)) bad('value must be a finite number.');
        }
    }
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
        if (UNSUPPORTED_REASON[type]) throw new Error(`Condition ${index + 1}: ${UNSUPPORTED_REASON[type]}`);
        const supported = ALLOWED_TYPES.has(type) || CUSTOM_RE.test(type) || SMC_TYPES.has(type);
        if (!supported) throw new Error(`Condition ${index + 1}: "${type || 'unknown'}" is not a supported entry indicator.`);
        const params = sanitizeParams(cond.params, type);
        validateTriggerParams(type, params);
        return {
            id: String(cond.id || `cond_${index + 1}`).slice(0, 60),
            type: type.slice(0, 60),
            params,
            // DCA-41: client label/summary are NOT authoritative — the
            // displayed summary is generated from validated params.
            label: '',
            summary: summarizeCondition(type, params),
        };
    });
    const seenIds = new Set();
    for (const c of entryConditions) {
        if (seenIds.has(c.id)) throw new Error(`Duplicate entry condition id "${c.id}". Each condition needs a unique id.`);
        seenIds.add(c.id);
    }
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
    SMC_TYPES,
    validateTriggerParams,
    MAX_CONDITIONS,
    CUSTOM_RE,
    normalizeEntryTriggerConfig,
    customIndicatorIdsFromConditions,
    triggerTimeframeMs,
    currentTriggerCandleOpenTs,
    pendingSignalExpiry,
    SIGNAL_GRACE_MS,
};
