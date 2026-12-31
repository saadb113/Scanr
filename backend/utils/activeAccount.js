'use strict';

// DASH-29: per-mode active trading account. Live is NEVER selected by
// fallback: an unknown/missing/other-mode preference is an explicit
// needs-selection state, not a silent live account.
const ACCOUNT_IDS = new Set(['', 'binance:mainnet', 'oanda:live', 'demo:paper']);

function modeForAccount(id) {
    if (id === 'binance:mainnet') return 'crypto';
    if (id === 'oanda:live') return 'forex';
    return null; // demo exists in both modes
}

function resolveActiveAccount({ accounts = [], activeAccounts = {}, legacyPreferred = '', mode = 'crypto' } = {}) {
    const ids = (accounts || []).map((a) => a.id);
    const perMode = String(activeAccounts?.[mode] || '').trim().toLowerCase();
    if (perMode) {
        return ids.includes(perMode)
            ? { active: perMode, needsSelection: false }
            : { active: '', needsSelection: ids.length > 0, reason: 'preferred-account-unavailable' };
    }
    const legacy = String(legacyPreferred || '').trim().toLowerCase();
    if (legacy) {
        const legacyMode = modeForAccount(legacy);
        if (legacyMode === null || legacyMode === mode) {
            return ids.includes(legacy)
                ? { active: legacy, needsSelection: false }
                : { active: '', needsSelection: ids.length > 0, reason: 'preferred-account-unavailable' };
        }
        // Preference belongs to the other mode: this mode has no choice yet.
        return { active: '', needsSelection: ids.length > 0, reason: 'no-selection-for-mode' };
    }
    if (ids.length === 1) return { active: ids[0], needsSelection: false };
    if (ids.length > 1) return { active: '', needsSelection: true, reason: 'no-selection-for-mode' };
    return { active: '', needsSelection: false };
}

module.exports = { ACCOUNT_IDS, modeForAccount, resolveActiveAccount };
