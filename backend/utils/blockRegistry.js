'use strict';

// BOT-26 / STRAT-04: server-side strategy validation against the block registry.
//
// blockRegistry.json is generated from the Strategy Builder catalogue
// (frontend/src/utils/strategyBlocks.js BLOCK_DEFS) — a test asserts the two stay
// identical so the server never accepts a type/parameter the builder does not
// define (or vice versa). Legacy action blocks that older strategies still carry
// (ENTER_LONG / ENTER_SHORT / STOP_LOSS / TAKE_PROFIT / POSITION_SIZE) are
// defined here with their own parameter rules.

const DEFS = require('./blockRegistry.json');
const instruments = require('../instruments');
let customEngine = null;
try { customEngine = require('./customIndicators'); } catch (_) { customEngine = null; }

const LEGACY_ACTION_DEFS = {
    ENTER_LONG: { zones: ['actions'], params: [] },
    ENTER_SHORT: { zones: ['actions'], params: [] },
    POSITION_SIZE: {
        zones: ['actions'],
        params: [
            { key: 'type', type: 'select', options: ['pct_capital', 'fixed_usdt'] },
            { key: 'value', type: 'number', min: 0.0001, max: 10000000 },
        ],
    },
    STOP_LOSS: {
        zones: ['actions'],
        params: [
            { key: 'type', type: 'select', options: ['points', 'rr', 'signal'] },
            { key: 'value', type: 'number', min: 0.0001, max: 10000000 },
        ],
    },
    TAKE_PROFIT: {
        zones: ['actions'],
        params: [
            { key: 'type', type: 'select', options: ['points', 'rr', 'signal'] },
            { key: 'value', type: 'number', min: 0.0001, max: 10000000 },
        ],
    },
};

const ENTRY_ACTION_TYPES = new Set(['ENTER_POSITION', 'ENTER_LONG', 'ENTER_SHORT']);
const BRANCH_TYPES = new Set(['if', 'elseif', 'else']);
const MAX_BLOCKS = 400;
const INTEGER_KEY_RE = /(period|Period|Bars|leverage|Hour|Minute|strength|count|confirmBars|length)$/;

function getDef(type) {
    if (Object.prototype.hasOwnProperty.call(DEFS, type)) return DEFS[type];
    if (Object.prototype.hasOwnProperty.call(LEGACY_ACTION_DEFS, type)) return LEGACY_ACTION_DEFS[type];
    return null;
}

function isCustomType(type) {
    try { return Boolean(customEngine && typeof customEngine.isCustomBlockType === 'function' && customEngine.isCustomBlockType(type)); }
    catch (_) { return false; }
}

function optionValues(options) {
    return (options || []).map((o) => (o && typeof o === 'object' ? o.value : o)).map(String);
}

function isConditionType(type) {
    const def = getDef(type);
    return Boolean(def && ((def.zones || []).includes('conditions') || (def.zones || []).includes('filters')));
}
function isFilterType(type) {
    const def = getDef(type);
    return Boolean(def && (def.zones || []).includes('filters'));
}
function isActionType(type) {
    const def = getDef(type);
    return Boolean(def && (def.zones || []).includes('actions'));
}

function validateParams(type, params, path, errors) {
    const def = getDef(type);
    if (!def) return;
    if (params !== undefined && params !== null && (typeof params !== 'object' || Array.isArray(params))) {
        errors.push({ path, message: `${type}: params must be an object.` });
        return;
    }
    const p = params || {};
    // AI-12 residual: crafted payloads cannot smuggle unknown params
    // (allowNoStop is the one documented extra, BOT-18) or array numbers.
    const known = new Set((def.params || []).map((spec) => spec.key));
    for (const key of Object.keys(p)) {
        if (!known.has(key) && key !== 'allowNoStop') {
            errors.push({ path, message: `${type}.${key} is not a recognised parameter.` });
        }
    }
    if (p.operator !== undefined && !['AND', 'OR'].includes(String(p.operator).toUpperCase())) {
        errors.push({ path, message: `${type}.operator must be AND or OR.` });
    }
    for (const spec of def.params || []) {
        const v = p[spec.key];
        if (v === undefined || v === null || v === '') continue;
        const label = `${type}.${spec.key}`;
        if (spec.type === 'number') {
            const num = Number(v);
            if (typeof v === 'boolean' || Array.isArray(v) || typeof v === 'object' || !Number.isFinite(num)) {
                errors.push({ path, message: `${label} must be a number (got "${v}").` });
                continue;
            }
            if (INTEGER_KEY_RE.test(spec.key) && !Number.isInteger(num)) {
                errors.push({ path, message: `${label} must be a whole number (got ${v}).` });
            }
            if (spec.min !== undefined && num < spec.min) errors.push({ path, message: `${label} must be at least ${spec.min} (got ${v}).` });
            if (spec.max !== undefined && num > spec.max) errors.push({ path, message: `${label} must be at most ${spec.max} (got ${v}).` });
        } else if (spec.type === 'select') {
            const allowed = optionValues(spec.options);
            if (allowed.length && !allowed.includes(String(v))) {
                errors.push({ path, message: `${label} must be one of: ${allowed.join(', ')} (got "${v}").` });
            }
        } else if (spec.type === 'text') {
            if (Array.isArray(v)) {
                if (v.length > 20 || v.some((item) => typeof item !== 'string')) errors.push({ path, message: `${label} must be a short list of text values.` });
            } else if (typeof v !== 'string') {
                errors.push({ path, message: `${label} must be text.` });
            } else if (v.length > 500) {
                errors.push({ path, message: `${label} is too long (max 500 characters).` });
            }
        }
    }
}

function validateGenericParams(params, path, errors) {
    if (params === undefined || params === null) return;
    if (typeof params !== 'object' || Array.isArray(params)) {
        errors.push({ path, message: 'Block params must be an object.' });
        return;
    }
    for (const [key, value] of Object.entries(params)) {
        if (value === undefined || value === null || value === '') continue;
        if (typeof value === 'number') {
            if (!Number.isFinite(value)) errors.push({ path, message: `Custom indicator param ${key} must be a finite number.` });
            else if (/^(period|Period|length|Length)$/.test(key) && (!Number.isInteger(value) || value < 1 || value > 5000)) {
                errors.push({ path, message: `Custom indicator param ${key} must be a whole number between 1 and 5000.` });
            }
        }
    }
}

// BOT-26: sizing / leverage / stop rules for an Enter Position block.
function validateEntryPosition(block, path, errors, cls) {
    const p = block.params || {};
    const leverageNum = Number(p.leverage ?? 1);
    const leverage = Number.isFinite(leverageNum) ? Math.max(1, Math.round(leverageNum)) : 1;
    const stopMode = p.stopMode || 'pnl';
    const sizeType = p.sizeType || 'pct_capital';
    const hasStop = stopMode === 'atr' || stopMode === 'percent' || sizeType === 'risk_pct' || (Number(p.slPnl) > 0);
    const leveraged = cls === 'forex' || leverage > 1;
    if (leveraged && !hasStop && p.allowNoStop !== true) {
        errors.push({
            path,
            message: cls === 'forex'
                ? 'Forex entries are margin-traded and require a stop-loss (or explicitly enable "Allow entry without a stop-loss").'
                : `Leveraged entries (${leverage}x) require a stop-loss (or explicitly enable "Allow entry without a stop-loss").`,
        });
    }
    if (!(Number(p.sizeValue ?? 1) > 0)) {
        errors.push({ path, message: 'ENTER_POSITION.sizeValue must be greater than zero.' });
    }
    // STRAT-14: hard caps by sizing mode (runtime additionally caps margin /
    // notional against live equity and leverage).
    const sizeValue = Number(p.sizeValue);
    if (Number.isFinite(sizeValue)) {
        if (sizeType === 'pct_capital' && sizeValue > 100) {
            errors.push({ path, message: 'ENTER_POSITION.sizeValue cannot exceed 100 (% of equity) in pct_capital mode.' });
        }
        if (sizeType === 'risk_pct' && sizeValue > 10) {
            errors.push({ path, message: 'ENTER_POSITION.sizeValue cannot exceed 10 (% of equity risked) in risk_pct mode.' });
        }
        if (sizeType === 'fixed_usdt' && sizeValue > 1000000) {
            errors.push({ path, message: 'ENTER_POSITION.sizeValue cannot exceed 1000000 (fixed margin cap) in fixed_usdt mode.' });
        }
    }
    if (Number.isFinite(leverageNum) && leverageNum > 125) {
        errors.push({ path, message: 'ENTER_POSITION.leverage cannot exceed 125.' });
    }
    if (p.direction !== undefined && !['long', 'short'].includes(String(p.direction))) {
        errors.push({ path, message: 'ENTER_POSITION.direction must be "long" or "short".' });
    }
}

const DAY_TOKENS = { sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2, wed: 3, wednesday: 3, thu: 4, thur: 4, thurs: 4, thursday: 4, fri: 5, friday: 5, sat: 6, saturday: 6 };
function validTimezone(tz) {
    try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch (_) { return false; }
}
function validateTimeBlocks(type, params, path, errors) {
    const p = params || {};
    if ((type === 'TRADING_HOURS' || type === 'DAY_OF_WEEK') && p.timezone) {
        if (!validTimezone(String(p.timezone))) errors.push({ path, message: `${type}.timezone "${p.timezone}" is not a valid IANA timezone.` });
    }
    if (type === 'DAY_OF_WEEK' && p.days !== undefined) {
        const tokens = Array.isArray(p.days) ? p.days : String(p.days).split(/[\s,;]+/).filter(Boolean);
        const valid = tokens.filter((t) => DAY_TOKENS[String(t).trim().toLowerCase()] !== undefined || /^[0-6]$/.test(String(t).trim()));
        if (!tokens.length || valid.length !== tokens.length) {
            errors.push({ path, message: 'DAY_OF_WEEK.days must list valid days (e.g. "Mon,Tue,Wed,Thu,Fri"); empty or unknown days are not defaulted.' });
        }
    }
}

// STRAT-15: custom-indicator blocks must reference an existing indicator the
// user owns, and a zone-output indicator can never drive a numeric condition.
function collectCustomBlocks(blocks, out = []) {
    const visitList = (list) => {
        for (const block of list || []) {
            if (block && isCustomType(block.type)) out.push(block);
        }
    };
    const visitChain = (chain) => {
        for (const branch of chain || []) {
            visitList(branch.conditions);
            visitChain(branch.children);
        }
    };
    if (blocks && typeof blocks === 'object') {
        visitList(blocks.filters);
        visitList(blocks.exitConditions);
        visitList(blocks.conditions);
        visitChain(blocks.ifBlocks);
    }
    return out;
}
function customOutputStyle(def) {
    const out = [...(def?.steps || [])].reverse().find((step) => step.type === 'OUTPUT');
    return out?.params?.style || 'line';
}
function validateCustomBlocks(blocks, defsById) {
    const errors = [];
    for (const block of collectCustomBlocks(blocks)) {
        const id = String(block.type).slice('CUSTOM:'.length);
        const def = defsById?.get ? defsById.get(id) : defsById?.[id];
        if (!def) {
            errors.push({ path: 'blocks', message: `Custom indicator block references a deleted or unknown indicator (${id}). Remove it or re-add the indicator before saving.` });
        } else if (customOutputStyle(def) === 'zone') {
            errors.push({ path: 'blocks', message: `Custom indicator "${def.name || id}" has a zone output, which cannot drive a numeric condition. Use a line/oscillator/band output or an SMC zone block.` });
        }
    }
    return errors;
}

// Validate the strategy rules object. Returns { errors: [{path, message}], hasEntry }.
function validateBlocks(blocks, { cls = 'crypto' } = {}) {
    const errors = [];
    const fail = (path, message) => errors.push({ path, message });
    if (blocks === undefined || blocks === null) return { errors: [{ path: 'blocks', message: 'Strategy rules are required.' }], hasEntry: false };
    if (typeof blocks !== 'object' || Array.isArray(blocks)) return { errors: [{ path: 'blocks', message: 'Strategy rules are not valid. Reload the builder and try again.' }], hasEntry: false };

    let blockCount = 0;
    const countBlock = () => {
        blockCount += 1;
        if (blockCount === MAX_BLOCKS + 1) fail('blocks', `Strategy has too many blocks (max ${MAX_BLOCKS}).`);
        return blockCount <= MAX_BLOCKS;
    };

    const filters = blocks.filters === undefined || blocks.filters === null ? [] : blocks.filters;
    const exitConditions = blocks.exitConditions === undefined || blocks.exitConditions === null ? [] : blocks.exitConditions;
    let ifBlocks = blocks.ifBlocks;
    if (ifBlocks === undefined || ifBlocks === null) {
        // Legacy shape: { conditions, actions } at the top level.
        if (Array.isArray(blocks.conditions) || Array.isArray(blocks.actions)) {
            ifBlocks = [{ type: 'if', conditions: blocks.conditions || [], actions: blocks.actions || [] }];
        } else {
            ifBlocks = [];
        }
    }
    if (!Array.isArray(filters)) { fail('blocks.filters', 'Filters must be a list.'); return { errors, hasEntry: false }; }
    if (!Array.isArray(exitConditions)) { fail('blocks.exitConditions', 'Exit conditions must be a list.'); return { errors, hasEntry: false }; }
    if (!Array.isArray(ifBlocks)) { fail('blocks.ifBlocks', 'IF branches must be a list.'); return { errors, hasEntry: false }; }

    const checkConditions = (list, path, zone) => {
        if (!Array.isArray(list)) { fail(path, `${zone === 'filters' ? 'Filters' : 'Conditions'} must be a list.`); return; }
        list.forEach((block, i) => {
            const bp = `${path}[${i}]`;
            if (!block || typeof block !== 'object' || Array.isArray(block) || typeof block.type !== 'string' || !block.type.trim()) { fail(bp, 'Invalid condition block.'); return; }
            if (!countBlock()) return;
            const type = block.type;
            // BOT-28: an optional per-block timeframe selects which candles a filter /
            // exit condition evaluates on (empty = the strategy timeframe).
            // VERIFY-C1: custom blocks carry timeframes too — validate them as well.
            if (block.timeframe !== undefined && block.timeframe !== null && block.timeframe !== ''
                && !/^(1m|3m|5m|15m|30m|1h|2h|4h|1d)$/.test(String(block.timeframe).toLowerCase())) {
                fail(bp, `Unknown timeframe "${block.timeframe}" on ${type} — use 1m, 3m, 5m, 15m, 30m, 1h, 2h, 4h or 1d.`);
            }
            if (isCustomType(type)) { validateGenericParams(block.params, bp, errors); return; }
            const def = getDef(type);
            if (!def || !isConditionType(type)) { fail(bp, `Unknown or invalid condition block "${type}".`); return; }
            if (zone === 'filters' && !isFilterType(type)) { fail(bp, `Block "${type}" cannot be used in Filters.`); return; }
            validateParams(type, block.params, bp, errors);
            validateTimeBlocks(type, block.params, bp, errors);
        });
    };

    checkConditions(filters, 'blocks.filters', 'filters');
    checkConditions(exitConditions, 'blocks.exitConditions', 'exit');

    let hasEntry = false;
    const checkActions = (list, path) => {
        if (!Array.isArray(list)) { fail(path, 'Actions must be a list.'); return; }
        // STRAT-14: exactly one entry action per branch; a second entry would
        // be silently ignored by the engine's first-match lookup.
        const entryCount = list.filter((b) => b && ENTRY_ACTION_TYPES.has(b.type)).length;
        if (entryCount > 1) fail(path, 'A branch can contain only one entry action (Enter Position / Enter Long / Enter Short). Split extra entries into their own IF / ELSE IF branch.');
        list.forEach((block, i) => {
            const bp = `${path}[${i}]`;
            if (!block || typeof block !== 'object' || Array.isArray(block) || typeof block.type !== 'string' || !block.type.trim()) { fail(bp, 'Invalid action block.'); return; }
            if (!countBlock()) return;
            const type = block.type;
            if (!isActionType(type)) { fail(bp, `Unknown or invalid action block "${type}".`); return; }
            if (ENTRY_ACTION_TYPES.has(type) || type === 'ALERT_ONLY') hasEntry = true;
            // allowNoStop is a BOT-18 opt-out flag, not a builder param — validate separately.
            const { allowNoStop, ...params } = block.params || {};
            if (allowNoStop !== undefined && typeof allowNoStop !== 'boolean') fail(bp, 'ENTER_POSITION.allowNoStop must be true or false.');
            validateParams(type, params, bp, errors);
            if (type === 'ENTER_POSITION') validateEntryPosition(block, bp, errors, cls);
        });
    };

    const checkChain = (chain, path, depth) => {
        if (!Array.isArray(chain)) { fail(path, 'IF branches must be a list.'); return; }
        let seenElse = false;
        chain.forEach((ifBlock, i) => {
            const bp = `${path}[${i}]`;
            if (!ifBlock || typeof ifBlock !== 'object' || Array.isArray(ifBlock)) { fail(bp, 'Invalid IF branch.'); return; }
            if (!countBlock()) return;
            const raw = String(ifBlock.type || 'if').toLowerCase();
            const type = raw === 'else_if' ? 'elseif' : raw;
            if (!BRANCH_TYPES.has(type)) { fail(bp, `Unknown branch type "${ifBlock.type}". Use if, elseif or else.`); return; }
            if (seenElse) fail(bp, 'ELSE must be the last branch in its chain.');
            if (type === 'else') seenElse = true;
            if (type !== 'else') {
                if (!Array.isArray(ifBlock.conditions) || ifBlock.conditions.length === 0) fail(`${bp}.conditions`, `${type.toUpperCase()} branch needs at least one condition.`);
                else checkConditions(ifBlock.conditions, `${bp}.conditions`, 'conditions');
            } else if (Array.isArray(ifBlock.conditions) && ifBlock.conditions.length) {
                fail(`${bp}.conditions`, 'ELSE branch must not have conditions.');
            }
            // A parent branch may carry no actions of its own when it only
            // gates nested children (engine: child action wins); a leaf
            // branch with no actions is a dead rule.
            const hasChildren = Array.isArray(ifBlock.children) && ifBlock.children.length > 0;
            if (!Array.isArray(ifBlock.actions) || (ifBlock.actions.length === 0 && !hasChildren)) fail(`${bp}.actions`, `${type.toUpperCase()} branch needs at least one action.`);
            else if (ifBlock.actions.length) checkActions(ifBlock.actions, `${bp}.actions`);
            if (ifBlock.children !== undefined && ifBlock.children !== null) {
                if (depth >= 3) fail(`${bp}.children`, 'Nested IF branches are limited to 3 levels.');
                else if (!Array.isArray(ifBlock.children)) fail(`${bp}.children`, 'Nested IF branches must be a list.');
                else checkChain(ifBlock.children, `${bp}.children`, depth + 1);
            }
        });
    };
    checkChain(ifBlocks, 'blocks.ifBlocks', 1);

    // VERIFY-C1: every distinct branch/block timeframe is fetched live and in
    // backtests; cap the total so a crafted strategy cannot fan out unbounded
    // candle fetches (the engines fetch at most 8 signal timeframes).
    {
        const tfs = new Set();
        const visitList = (list) => { for (const b of list || []) if (b?.timeframe) tfs.add(String(b.timeframe).toLowerCase()); };
        visitList(filters); visitList(exitConditions); visitList(blocks.conditions);
        const visitChain = (chain) => {
            for (const branch of chain || []) {
                if (branch?.timeframe) tfs.add(String(branch.timeframe).toLowerCase());
                visitList(branch?.conditions);
                visitChain(branch?.children);
            }
        };
        visitChain(ifBlocks);
        if (tfs.size > 8) fail('blocks', `Strategy uses ${tfs.size} distinct branch/block timeframes (${[...tfs].join(', ')}); at most 8 are fetched. Remove some per-block or branch timeframes.`);
    }
    if (ifBlocks.length === 0) fail('blocks.ifBlocks', 'Add at least one IF branch with an entry action.');
    if (!hasEntry) fail('blocks.ifBlocks', 'Strategy needs at least one entry action (Enter Position, Enter Long/Short or Alert Only).');
    return { errors, hasEntry };
}

// STRAT-04: the coin list must be explicit and every symbol must exist in the
// instrument registry for the strategy's asset class (no silent defaults).
async function validateCoins(coins, cls = 'crypto') {
    const errors = [];
    const list = Array.isArray(coins) ? coins : [];
    if (!list.length) {
        errors.push({ path: 'coins', message: 'Add at least one coin/symbol — an explicit symbol list is required.' });
        return errors;
    }
    if (list.length > 50) errors.push({ path: 'coins', message: 'Too many symbols (max 50).' });
    const seen = new Set();
    const mongoose = require('mongoose');
    for (const raw of list) {
        const sym = String(raw || '').trim().toUpperCase();
        if (!sym) { errors.push({ path: 'coins', message: 'Empty symbol in the coin list.' }); continue; }
        if (seen.has(sym)) continue;
        seen.add(sym);
        let inst = instruments.seedInstrumentFor(sym);
        // Instruments synced from the exchange live in MongoDB; only ask the DB when connected.
        if (!inst && mongoose.connection && mongoose.connection.readyState === 1) {
            try { inst = await instruments.getInstrument(sym); } catch (_) { inst = null; }
        }
        if (!inst) { errors.push({ path: 'coins', message: `Unknown symbol "${sym}" — it is not in the instrument list.` }); continue; }
        const isForexInst = inst.assetClass === 'forex';
        if (cls === 'forex' && !isForexInst) errors.push({ path: 'coins', message: `"${sym}" is not a forex/OANDA instrument — a forex strategy needs forex symbols such as EUR_USD.` });
        if (cls !== 'forex' && isForexInst) errors.push({ path: 'coins', message: `"${sym}" is a forex symbol — add it to a forex strategy or choose a crypto pair such as BTCUSDT.` });
    }
    return errors;
}

module.exports = {
    DEFS,
    LEGACY_ACTION_DEFS,
    ENTRY_ACTION_TYPES,
    getDef,
    isConditionType,
    isFilterType,
    isActionType,
    validateParams,
    validateBlocks,
    validateCoins,
    collectCustomBlocks,
    validateCustomBlocks,
    customOutputStyle,
    _internal: { optionValues },
};
