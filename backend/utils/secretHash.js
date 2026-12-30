'use strict';

// SYS-01 / SYS-33: one-way hashing for high-entropy bearer secrets that must be
// looked up by value (license keys, affiliate dashboard tokens). Only the SHA-256
// digest is stored; the raw secret is shown once when it is generated.
// No server-side key/rotation is needed: the inputs carry ~100+ bits of entropy
// (license keys are 20 chars of A-Z0-9; affiliate tokens are 192 random bits),
// so a leaked database cannot be brute-forced back to the raw secret.

const crypto = require('crypto');

const HASH_RE = /^[a-f0-9]{64}$/;

function normalizeLicenseKey(raw) {
    return String(raw == null ? '' : raw).trim().toUpperCase();
}

// License keys are case-insensitive canonical "SCAN-XXXX-XXXX-XXXX-XXXX".
function hashLicenseKey(raw) {
    const key = normalizeLicenseKey(raw);
    return key ? crypto.createHash('sha256').update(key).digest('hex') : '';
}

// Affiliate tokens are case-sensitive base64url strings.
function hashAffiliateToken(raw) {
    const token = String(raw == null ? '' : raw).trim();
    return token ? crypto.createHash('sha256').update(token).digest('hex') : '';
}

function isSecretHash(value) {
    return HASH_RE.test(String(value || ''));
}

function tailOf(raw, n = 4) {
    const s = String(raw == null ? '' : raw).trim();
    return s.length > n ? s.slice(-n) : s;
}

// "SCAN-ABCD-EFGH-IJKL-MNOP" → "SCAN-••••-••••-••••-MNOP" (safe to display/store).
function maskLicenseKey(raw) {
    const s = String(raw == null ? '' : raw).trim();
    if (!s) return '';
    return `SCAN-\u2022\u2022\u2022\u2022-\u2022\u2022\u2022\u2022-\u2022\u2022\u2022\u2022-${tailOf(s, 4)}`;
}

module.exports = {
    HASH_RE,
    normalizeLicenseKey,
    hashLicenseKey,
    hashAffiliateToken,
    isSecretHash,
    tailOf,
    maskLicenseKey,
};
