'use strict';

const crypto = require('crypto');

// ── Versioned credential encryption [SYS-09] ──────────────────────────────
// New ciphertext format:  v2.<keyId>.<iv>.<tag>.<ciphertext>   (AES-256-GCM, optional AAD)
// Legacy format:          v1.<iv>.<tag>.<ciphertext>           (key = sha256(CREDENTIALS_KEY || SESSION_SECRET))
//
// Key ring:
//   CREDENTIALS_KEY_RING  optional comma-separated key material, NEWEST FIRST (first = active)
//   CREDENTIALS_KEY       active key (used when no ring is set); dedicated to credentials
//   SESSION_SECRET        only used to DECRYPT legacy v1 blobs — rotating it never breaks v2 data
// In production a dedicated CREDENTIALS_KEY (or ring) is required; SESSION_SECRET alone is refused.
// Old/previous keys stay in CREDENTIALS_KEY_RING so data can be decrypted and lazily re-encrypted
// with reencrypt()/needsReencrypt(). After migrating, set CREDENTIALS_STRICT=1 (or
// CREDENTIALS_PLAINTEXT_CUTOFF=<ISO date>) to reject legacy plaintext values.

const PREFIX_V2 = 'v2.';
let devSecrets = null;
let warnedDev = false;

function productionLike() { return process.env.NODE_ENV === 'production'; }

function configuredSecrets() {
    const ring = String(process.env.CREDENTIALS_KEY_RING || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (ring.length) return ring;
    const single = String(process.env.CREDENTIALS_KEY || '').trim();
    if (single) return [single];
    return [];
}

function activeSecrets() {
    const configured = configuredSecrets();
    if (configured.length) return configured;
    if (productionLike()) throw new Error('CREDENTIALS_KEY (or CREDENTIALS_KEY_RING) must be set in production.');
    if (!devSecrets) {
        devSecrets = [crypto.randomBytes(32).toString('hex')];
        console.warn('[credentials] No CREDENTIALS_KEY set - using an ephemeral development key.');
    }
    return devSecrets;
}

function assertCredentialsKey() {
    if (!productionLike()) return;
    if (!configuredSecrets().length) {
        throw new Error('CREDENTIALS_KEY (or CREDENTIALS_KEY_RING) must be set in production. SESSION_SECRET is not accepted as the credential key.');
    }
}

function deriveKey(secret) { return crypto.createHash('sha256').update(String(secret)).digest(); }
function keyIdFor(secret) { return crypto.createHash('sha256').update(`key-id:${secret}`).digest('hex').slice(0, 12); }
function activeKey() { const secret = activeSecrets()[0]; return { secret, key: deriveKey(secret), id: keyIdFor(secret) }; }

function encrypt(value, aad = '') {
    const plain = String(value || '');
    if (!plain) return ''; // empty stays empty
    const { key, id } = activeKey();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    if (aad) cipher.setAAD(Buffer.from(String(aad), 'utf8'));
    const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${PREFIX_V2}${id}.${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

function decryptV2(stored, aad) {
    const parts = stored.split('.');
    if (parts.length !== 5) return '';
    const [, id, ivPart, tagPart, dataPart] = parts;
    if (!id || !ivPart || !tagPart || !dataPart) return '';
    const candidates = [];
    try { candidates.push(...activeSecrets()); } catch (_) { return ''; }
    // v1 blobs used the same secret material; include SESSION_SECRET as a legacy candidate for v1 only.
    const key = candidates.map((s) => ({ id: keyIdFor(s), key: deriveKey(s) })).find((k) => k.id === id);
    if (!key) return '';
    try {
        const decipher = crypto.createDecipheriv('aes-256-gcm', key.key, Buffer.from(ivPart, 'base64url'));
        if (aad) decipher.setAAD(Buffer.from(String(aad), 'utf8'));
        decipher.setAuthTag(Buffer.from(tagPart, 'base64url'));
        return Buffer.concat([decipher.update(Buffer.from(dataPart, 'base64url')), decipher.final()]).toString('utf8');
    } catch (_) { return ''; }
}

function decryptV1(stored) {
    const parts = stored.split('.');
    if (parts.length !== 4) return '';
    const [, ivPart, tagPart, dataPart] = parts;
    if (!ivPart || !tagPart || !dataPart) return '';
    // Legacy v1 key candidates: current keys plus SESSION_SECRET (rotation survival).
    const secrets = [];
    try { secrets.push(...activeSecrets()); } catch (_) { /* production without key: nothing to try */ }
    if (process.env.SESSION_SECRET) secrets.push(process.env.SESSION_SECRET);
    if (process.env.CREDENTIALS_KEY) secrets.push(process.env.CREDENTIALS_KEY);
    for (const secret of [...new Set(secrets)]) {
        try {
            const decipher = crypto.createDecipheriv('aes-256-gcm', deriveKey(secret), Buffer.from(ivPart, 'base64url'));
            decipher.setAuthTag(Buffer.from(tagPart, 'base64url'));
            return Buffer.concat([decipher.update(Buffer.from(dataPart, 'base64url')), decipher.final()]).toString('utf8');
        } catch (_) { /* try next candidate */ }
    }
    return '';
}

function plaintextRejected() {
    if (process.env.CREDENTIALS_STRICT === '1') return true;
    const cutoff = process.env.CREDENTIALS_PLAINTEXT_CUTOFF;
    if (cutoff) { const t = Date.parse(cutoff); if (Number.isFinite(t) && Date.now() > t) return true; }
    return false;
}

function decrypt(value, aad = '') {
    const stored = String(value || '');
    if (!stored) return '';
    if (stored.startsWith(PREFIX_V2)) return decryptV2(stored, aad);
    if (stored.startsWith('v1.')) return decryptV1(stored);
    // Legacy plaintext: readable during the migration window, rejected after the cutoff/strict flag.
    return plaintextRejected() ? '' : stored;
}

function isEncrypted(value) {
    const s = String(value || '');
    return s.startsWith(PREFIX_V2) || s.startsWith('v1.');
}

function activeKeyId() {
    try { return activeKey().id; } catch (_) { return ''; }
}

// True when a stored value is legacy v1, encrypted with a non-active (old) key, or plaintext.
function needsReencrypt(value) {
    const s = String(value || '');
    if (!s) return false;
    if (s.startsWith('v1.')) return true;
    if (s.startsWith(PREFIX_V2)) return !s.startsWith(`${PREFIX_V2}${activeKeyId()}.`);
    return true; // plaintext
}

// Re-encrypt with the active key (no-op for empty values or values we cannot decrypt).
function reencrypt(value, aad = '') {
    const stored = String(value || '');
    if (!stored) return stored;
    const plain = decrypt(stored, aad);
    if (!plain) return stored;
    return encrypt(plain, aad);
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

module.exports = {
    encrypt, decrypt, isEncrypted, needsReencrypt, reencrypt, activeKeyId, assertCredentialsKey,
    encryptBybitStoreUpdate, decryptBybitStoreDoc,
};
