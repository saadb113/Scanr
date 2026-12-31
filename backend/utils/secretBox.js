'use strict';

// Encrypt-on-write / mask-on-read helpers for non-exchange secrets [SYS-01].
// Legacy plaintext values are still readable (open) and become ciphertext the next
// time the field is written. A masked value returned by an API is never written
// back as if it were the secret: sealFieldUpdate treats blank/masked input as "keep".
const credentials = require('./credentials');

const MASK_DOTS = '••••••••';

function isMaskedValue(v) {
    const s = String(v == null ? '' : v);
    return s.includes('•') || s === '********' || /^\*{4,}/.test(s);
}

function seal(value, aad = '') {
    const s = String(value == null ? '' : value).trim();
    if (!s) return '';
    if (credentials.isEncrypted(s)) {
        // Upgrade unbound/legacy blobs to the AAD-bound format on write.
        if (aad && credentials.needsReencrypt(s, aad)) {
            const upgraded = credentials.reencrypt(s, aad);
            if (upgraded !== s) return upgraded;
        }
        return s;
    }
    return credentials.encrypt(s, aad);
}

function open(stored, aad = '') {
    const s = String(stored == null ? '' : stored);
    if (!s) return '';
    if (credentials.isEncrypted(s)) return credentials.decrypt(s, aad);
    // Legacy plaintext: readable only during the migration window. SYS-09:
    // secretBox must honour the same strict/cutoff rule as credentials.decrypt
    // (it previously returned plaintext indefinitely).
    return credentials.plaintextRejected() ? '' : s;
}

function mask(stored, aad = '') {
    const plain = open(stored, aad);
    if (!plain) return '';
    const tail = plain.length > 4 ? plain.slice(-4) : '';
    return `${MASK_DOTS}${tail}`;
}

// Write semantics for a secret field:
//   undefined / '' / masked value  → keep the currently stored (encrypted) value
//   null / { clear: true }         → clear it
//   any other string               → encrypt and store
function sealFieldUpdate(incoming, currentStored, aad = '') {
    const keep = () => (currentStored ? seal(currentStored, aad) : ''); // also upgrades legacy plaintext/unbound on write
    if (incoming === undefined) return keep();
    if (incoming === null) return '';
    if (typeof incoming === 'object' && incoming && incoming.clear === true) return '';
    if (typeof incoming !== 'string') return keep();
    const s = incoming.trim();
    if (!s || isMaskedValue(s)) return keep();
    return seal(s, aad);
}

// Mask every secret nested in a Settings document before it is sent to a client.
function publicSettings(doc) {
    if (!doc || typeof doc !== 'object') return doc || {};
    const out = { ...doc };
    const aad = (field) => credentials.aadFor(doc.userId, 'settings', field);
    if ('appPin' in out) {
        const rawPin = out.appPin || '';
        out.appPin = rawPin ? MASK_DOTS : '';
        out.hasAppPin = Boolean(open(rawPin, aad('appPin')));
        out.hasAppPassword = Boolean(out.appPassword);
    }
    if (out.appPassword) out.appPassword = MASK_DOTS;
    if (out.discord && typeof out.discord === 'object') {
        const raw = out.discord.webhookUrl || '';
        out.discord = { ...out.discord, webhookUrl: mask(raw, aad('discord.webhookUrl')), hasWebhook: Boolean(open(raw, aad('discord.webhookUrl'))) };
    }
    if (out.telegram && typeof out.telegram === 'object') {
        const raw = out.telegram.botToken || '';
        out.telegram = { ...out.telegram, botToken: mask(raw, aad('telegram.botToken')), hasBotToken: Boolean(open(raw, aad('telegram.botToken'))) };
    }
    if (out.ai && typeof out.ai === 'object') {
        const ai = { ...out.ai };
        for (const k of ['kimiApiKey', 'glmApiKey', 'claudeApiKey']) {
            const raw = ai[k] || '';
            ai[k] = mask(raw, aad(`ai.${k}`));
            ai[`has${k[0].toUpperCase()}${k.slice(1)}`] = Boolean(open(raw, aad(`ai.${k}`)));
        }
        out.ai = ai;
    }
    return out;
}

module.exports = { seal, open, mask, isMaskedValue, sealFieldUpdate, publicSettings, MASK_DOTS };
