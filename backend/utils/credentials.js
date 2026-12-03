'use strict';

const crypto = require('crypto');

// Dedicated key when available; SESSION_SECRET is the stable fallback.
function encryptionKey() {
    const secret = process.env.CREDENTIALS_KEY
        || process.env.SESSION_SECRET
        || 'scanr-local-credentials';
    return crypto.createHash('sha256').update(secret).digest();
}

function encrypt(value) {
    const plain = String(value || '');
    if (!plain) return '';

    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
    const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `v1.${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

function decrypt(value) {
    const stored = String(value || '');
    if (!stored) return '';
    if (!stored.startsWith('v1.')) return stored; // legacy/plaintext values

    const [, ivPart, tagPart, dataPart] = stored.split('.');
    if (!ivPart || !tagPart || !dataPart) return '';
    try {
        const decipher = crypto.createDecipheriv(
            'aes-256-gcm',
            encryptionKey(),
            Buffer.from(ivPart, 'base64url')
        );
        decipher.setAuthTag(Buffer.from(tagPart, 'base64url'));
        return Buffer.concat([
            decipher.update(Buffer.from(dataPart, 'base64url')),
            decipher.final(),
        ]).toString('utf8');
    } catch (_) {
        return '';
    }
}

function isEncrypted(value) {
    return String(value || '').startsWith('v1.');
}

module.exports = { encrypt, decrypt, isEncrypted };
