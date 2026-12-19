'use strict';

const crypto = require('crypto');

// Dedicated key when available; SESSION_SECRET is the stable fallback.
// There is deliberately NO hard-coded fallback: a known default would let
// anyone decrypt stored exchange/AI credentials if the env var is missing.
let cachedKey = null;
function encryptionKey() {
    if (cachedKey) return cachedKey;
    const secret = process.env.CREDENTIALS_KEY || process.env.SESSION_SECRET;
    if (!secret) {
        if (process.env.NODE_ENV === 'production') {
            throw new Error('CREDENTIALS_KEY or SESSION_SECRET must be set in production.');
        }
        cachedKey = crypto.randomBytes(32);
        console.warn('[credentials] No CREDENTIALS_KEY/SESSION_SECRET set - using an ephemeral development key.');
        return cachedKey;
    }
    cachedKey = crypto.createHash('sha256').update(secret).digest();
    return cachedKey;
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

// Bybit credentials live under mainnet/testnet sub-objects. Encrypt both on
// write and decrypt on read (legacy plaintext values still decrypt as-is, then
// get encrypted the next time the user saves).
function encryptBybitStoreUpdate(raw) {
    const cleanCred = (cred) => {
        if (!cred || typeof cred !== 'object') return undefined;
        const out = {};
        if (typeof cred.apiKey === 'string' && cred.apiKey.trim()) out.apiKey = encrypt(cred.apiKey.trim().slice(0, 200));
        else out.apiKey = '';
        if (typeof cred.apiSecret === 'string' && cred.apiSecret.trim()) out.apiSecret = encrypt(cred.apiSecret.trim().slice(0, 200));
        else out.apiSecret = '';
        return out;
    };
    const update = {};
    if (['mainnet', 'testnet'].includes(raw?.activeEnv)) update.activeEnv = raw.activeEnv;
    const mainnet = cleanCred(raw?.mainnet);
    const testnet = cleanCred(raw?.testnet);
    if (mainnet !== undefined) update.mainnet = mainnet;
    if (testnet !== undefined) update.testnet = testnet;
    return update;
}

function decryptBybitStoreDoc(doc) {
    if (!doc) return doc;
    const out = { ...doc };
    for (const env of ['mainnet', 'testnet']) {
        const cred = out[env];
        if (cred && typeof cred === 'object') {
            out[env] = {
                ...cred,
                apiKey: cred.apiKey ? decrypt(cred.apiKey) : '',
                apiSecret: cred.apiSecret ? decrypt(cred.apiSecret) : '',
            };
        }
    }
    return out;
}

module.exports = { encrypt, decrypt, isEncrypted, encryptBybitStoreUpdate, decryptBybitStoreDoc };
