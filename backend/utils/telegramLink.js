'use strict';

// Signed, expiring one-time Telegram link tokens [SYS-02].
// Telegram limits a /start deep-link parameter to 64 characters of [A-Za-z0-9_-], so the
// token is compact and uses only that alphabet:
//   "tg1" + base64url(payload 35 chars) + base64url(hmac-sha256 truncated to 16 bytes = 22 chars)
// payload (26 bytes): user ObjectId (12) | nonce (8) | expiry unix seconds (6, big-endian)
// It does NOT reveal the user's database id in plain text and cannot be forged without the server secret.
const crypto = require('crypto');

function signingKey() {
    const secret = process.env.TELEGRAM_LINK_SECRET || process.env.CREDENTIALS_KEY || process.env.SESSION_SECRET;
    if (!secret) {
        if (process.env.NODE_ENV === 'production') throw new Error('CREDENTIALS_KEY or SESSION_SECRET must be set to sign Telegram link tokens.');
        return crypto.createHash('sha256').update('scanr-dev-telegram-link-key').digest();
    }
    return crypto.createHash('sha256').update(`telegram-link:${secret}`).digest();
}
const signBuffer = (payload) => crypto.createHmac('sha256', signingKey()).update(payload).digest().subarray(0, 16);

function createTelegramLinkToken(userId, { ttlMs = 10 * 60 * 1000, now = Date.now(), nonce = crypto.randomBytes(8).toString('hex') } = {}) {
    const uid = String(userId || '').toLowerCase();
    if (!/^[a-f0-9]{24}$/.test(uid)) throw new Error('A valid user id is required.');
    const expiresAt = now + Math.max(1000, Math.min(24 * 3600 * 1000, Number(ttlMs) || 600000));
    const buf = Buffer.alloc(26);
    Buffer.from(uid, 'hex').copy(buf, 0, 0, 12);
    Buffer.from(String(nonce).replace(/[^a-f0-9]/gi, '').padEnd(16, '0').slice(0, 16), 'hex').copy(buf, 12, 0, 8);
    buf.writeUIntBE(Math.floor(expiresAt / 1000), 20, 6);
    const payload = buf.toString('base64url'); // 35 chars
    const sig = signBuffer(payload).toString('base64url'); // 22 chars
    return { token: `tg1${payload}${sig}`, nonce: String(nonce), expiresAt };
}

function verifyTelegramLinkToken(token, { now = Date.now() } = {}) {
    const raw = String(token || '');
    if (raw.length !== 60 || !raw.startsWith('tg1')) return { ok: false, reason: 'malformed' };
    const payload = raw.slice(3, 38);
    const sig = raw.slice(38);
    let buf;
    try { buf = Buffer.from(payload, 'base64url'); } catch (_) { return { ok: false, reason: 'malformed' }; }
    if (buf.length !== 26) return { ok: false, reason: 'malformed' };
    const expected = signBuffer(payload).toString('base64url');
    const a = Buffer.from(sig); const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return { ok: false, reason: 'bad_signature' };
    const expiresAtMs = buf.readUIntBE(20, 6) * 1000;
    if (!(expiresAtMs > now)) return { ok: false, reason: 'expired' };
    return { ok: true, userId: buf.subarray(0, 12).toString('hex'), nonce: buf.subarray(12, 20).toString('hex'), expiresAt: expiresAtMs };
}

module.exports = { createTelegramLinkToken, verifyTelegramLinkToken };
