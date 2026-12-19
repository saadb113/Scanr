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
const CACHE_TTL_MS = envNumber('CALENDAR_CACHE_TTL_MS', 5 * 60 * 1000); // 5m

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
    CACHE_TTL_MS,
    DEFILLAMA_DATASETS_BASE,
    DEFILLAMA_PRICE_BASE,
    CRYPTOPANIC_API_BASE,
    NEWS_FILTERS,
    UNLOCK_PAST_DAYS,
    UNLOCK_FUTURE_DAYS,
};
