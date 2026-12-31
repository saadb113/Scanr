'use strict';

// SYS-05: account-lifecycle primitives — hashed single-use tokens (email
// verification / password reset), TOTP MFA (RFC 4226/6238, no dependency),
// and one-time recovery codes. Raw tokens/codes are only ever returned to
// the owner once (email link / setup response); at rest we store SHA-256
// digests, and the TOTP secret is encrypted with the credential key ring.

const crypto = require('crypto');

function generateToken() {
    return crypto.randomBytes(32).toString('base64url');
}

function hashToken(token) {
    return crypto.createHash('sha256').update(String(token || '')).digest('hex');
}

// Constant-time check of a presented token against a stored hash + expiry.
function tokenValid(presented, storedHash, expiresAt, now = Date.now()) {
    if (!presented || !storedHash) return false;
    const exp = expiresAt ? new Date(expiresAt).getTime() : NaN;
    if (!Number.isFinite(exp) || exp <= now) return false;
    const a = Buffer.from(hashToken(presented), 'hex');
    const b = Buffer.from(String(storedHash), 'hex');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ── Base32 (RFC 4648, no padding) ────────────────────────────
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32Encode(buf) {
    let bits = 0, value = 0, out = '';
    for (const byte of buf) {
        value = (value << 8) | byte;
        bits += 8;
        while (bits >= 5) {
            out += B32[(value >>> (bits - 5)) & 31];
            bits -= 5;
        }
    }
    if (bits > 0) out += B32[(value << (5 - bits)) & 31];
    return out;
}
function base32Decode(str) {
    const clean = String(str || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
    let bits = 0, value = 0;
    const out = [];
    for (const ch of clean) {
        value = (value << 5) | B32.indexOf(ch);
        bits += 5;
        if (bits >= 8) {
            out.push((value >>> (bits - 8)) & 0xff);
            bits -= 8;
        }
    }
    return Buffer.from(out);
}

function generateTotpSecret() {
    return base32Encode(crypto.randomBytes(20));
}

function hotp(secretBase32, counter, digits = 6) {
    const key = base32Decode(secretBase32);
    const msg = Buffer.alloc(8);
    msg.writeBigUInt64BE(BigInt(counter));
    const digest = crypto.createHmac('sha1', key).update(msg).digest();
    const offset = digest[digest.length - 1] & 0x0f;
    const code = ((digest[offset] & 0x7f) << 24)
        | ((digest[offset + 1] & 0xff) << 16)
        | ((digest[offset + 2] & 0xff) << 8)
        | (digest[offset + 3] & 0xff);
    return String(code % (10 ** digits)).padStart(digits, '0');
}

function totpAt(secretBase32, timeMs = Date.now(), stepSeconds = 30) {
    return hotp(secretBase32, Math.floor(timeMs / 1000 / stepSeconds));
}

// Accept the current step ±1 (clock skew), constant-time per candidate.
function verifyTotp(secretBase32, code, timeMs = Date.now()) {
    const presented = String(code || '').trim();
    if (!/^\d{6}$/.test(presented) || !secretBase32) return false;
    const counter = Math.floor(timeMs / 1000 / 30);
    let ok = false;
    for (const c of [counter - 1, counter, counter + 1]) {
        const expected = hotp(secretBase32, c);
        if (crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(presented))) ok = true;
    }
    return ok;
}

function otpauthUrl(secretBase32, account, issuer = 'Scanr') {
    return `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`
        + `?secret=${secretBase32}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}

// Recovery codes: shown once, stored hashed, each usable once.
function generateRecoveryCodes(count = 8) {
    const codes = [];
    for (let i = 0; i < count; i += 1) {
        const raw = crypto.randomBytes(5).toString('hex').toUpperCase();
        codes.push(`${raw.slice(0, 5)}-${raw.slice(5)}`);
    }
    return codes;
}
function hashRecoveryCode(code) {
    return hashToken(String(code || '').trim().toUpperCase());
}

module.exports = {
    generateToken, hashToken, tokenValid,
    base32Encode, base32Decode, generateTotpSecret, hotp, totpAt, verifyTotp, otpauthUrl,
    generateRecoveryCodes, hashRecoveryCode,
};
