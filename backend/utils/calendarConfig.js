'use strict';

// Central configuration/tuning constants for the Economic Calendar data
// pipelines (token unlocks, news, macro schedule).

function envNumber(name, fallback) {
    const n = Number(process.env[name]);
    return Number.isFinite(n) && n > 0 ? n : fallback;
}

// Configurable impact thresholds for token unlocks based on % of supply.
// Override with UNLOCK_IMPACT_HIGH_PCT / UNLOCK_IMPACT_MEDIUM_PCT env vars.
const UNLOCK_IMPACT_THRESHOLDS = {
    HIGH_PCT: envNumber('UNLOCK_IMPACT_HIGH_PCT', 5),
    MEDIUM_PCT: envNumber('UNLOCK_IMPACT_MEDIUM_PCT', 1),
};

function classifyUnlockImpact(pctOfSupply) {
    const pct = Number(pctOfSupply);
    if (!Number.isFinite(pct)) return 'low';
    if (pct >= UNLOCK_IMPACT_THRESHOLDS.HIGH_PCT) return 'high';
    if (pct >= UNLOCK_IMPACT_THRESHOLDS.MEDIUM_PCT) return 'medium';
    return 'low';
}

// Tracked protocols for the per-protocol DefiLlama public dataset loop.
// The free bulk /emissions endpoint is now Pro-only, so we pull the public
// per-protocol files from defillama-datasets.llama.fi (same files
// defillama.com/unlocks renders) for this tracked list. Override with
// UNLOCK_TRACKED_SLUGS=slug1,slug2,...
const DEFAULT_TRACKED_UNLOCK_SLUGS = [
    'arbitrum', 'layerzero', 'ethena', 'sui', 'aptos', 'sei', 'celestia',
    'injective', 'jito', 'starknet', 'aave', 'ens', 'worldcoin', 'sky',
    'dymension',
];

function getTrackedUnlockSlugs() {
    const raw = String(process.env.UNLOCK_TRACKED_SLUGS || '').trim();
    if (!raw) return DEFAULT_TRACKED_UNLOCK_SLUGS.slice();
    const list = raw.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
    return list.length ? [...new Set(list)] : DEFAULT_TRACKED_UNLOCK_SLUGS.slice();
}

const UNLOCK_SYNC_INTERVAL_MS = envNumber('UNLOCK_SYNC_INTERVAL_MS', 8 * 60 * 60 * 1000); // 8h
const NEWS_SYNC_INTERVAL_MS = envNumber('NEWS_SYNC_INTERVAL_MS', 10 * 60 * 1000); // 10m
const MACRO_SYNC_INTERVAL_MS = envNumber('MACRO_SYNC_INTERVAL_MS', 30 * 60 * 1000); // 30m
const CACHE_TTL_MS = envNumber('CALENDAR_CACHE_TTL_MS', 5 * 60 * 1000); // 5m

// Automatic macro-economic calendar feed (no API key required).
const MACRO_API_BASE = process.env.MACRO_CALENDAR_API_BASE || 'https://economic-calendar.tradingview.com/events';
const DEFAULT_MACRO_COUNTRIES = ['US', 'EU', 'DE', 'GB', 'JP', 'CA', 'AU', 'NZ', 'CN', 'CH'];
function getMacroCountries() {
    const raw = String(process.env.MACRO_CALENDAR_COUNTRIES || '').trim();
    if (!raw) return DEFAULT_MACRO_COUNTRIES.slice();
    const list = raw.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
    return list.length ? [...new Set(list)] : DEFAULT_MACRO_COUNTRIES.slice();
}
// Rolling window: covers the date strip's recent days + a three-week lookahead.
const MACRO_PAST_DAYS = envNumber('MACRO_SYNC_PAST_DAYS', 15);
const MACRO_FUTURE_DAYS = envNumber('MACRO_SYNC_FUTURE_DAYS', 21);
// Keep the calendar focused on market-moving releases (Medium + High impact).
// Set MACRO_INCLUDE_LOW=true to also store low-impact items such as speeches/surveys.
const MACRO_INCLUDE_LOW = String(process.env.MACRO_INCLUDE_LOW || '').toLowerCase() === 'true';

const DEFILLAMA_DATASETS_BASE = process.env.DEFILLAMA_DATASETS_BASE || 'https://defillama-datasets.llama.fi';
const DEFILLAMA_PRICE_BASE = process.env.DEFILLAMA_PRICE_BASE || 'https://coins.llama.fi';

const CRYPTOPANIC_API_BASE = process.env.CRYPTOPANIC_API_BASE || 'https://cryptopanic.com/api/free/v1/posts/';
// RSS news sources available as filters on the News tab.
const NEWS_FILTERS = ['cointelegraph', 'decrypt', 'cryptoslate', 'bitcoinmagazine', 'theblock', 'beincrypto'];

// Unlock sync window: recent history + future schedule stored in our DB.
const UNLOCK_PAST_DAYS = envNumber('UNLOCK_SYNC_PAST_DAYS', 30);
const UNLOCK_FUTURE_DAYS = envNumber('UNLOCK_SYNC_FUTURE_DAYS', 400);

module.exports = {
    UNLOCK_IMPACT_THRESHOLDS,
    classifyUnlockImpact,
    DEFAULT_TRACKED_UNLOCK_SLUGS,
    getTrackedUnlockSlugs,
    UNLOCK_SYNC_INTERVAL_MS,
    NEWS_SYNC_INTERVAL_MS,
    MACRO_SYNC_INTERVAL_MS,
    MACRO_API_BASE,
    getMacroCountries,
    MACRO_PAST_DAYS,
    MACRO_FUTURE_DAYS,
    MACRO_INCLUDE_LOW,
    CACHE_TTL_MS,
    DEFILLAMA_DATASETS_BASE,
    DEFILLAMA_PRICE_BASE,
    CRYPTOPANIC_API_BASE,
    NEWS_FILTERS,
    UNLOCK_PAST_DAYS,
    UNLOCK_FUTURE_DAYS,
};
