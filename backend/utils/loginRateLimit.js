'use strict';

// SYS-05: per-account + per-IP login throttling in a shared (Mongo) store,
// so limits survive restarts and apply across instances. The previous
// limiter was in-memory per-IP only. Keys are hashed (no raw emails/IPs at
// rest beyond the hash). Window is fixed: first failure opens the window,
// `max` failures inside it blocks further attempts until it expires — a
// delay, not a permanent lockout (avoids victim-lockout DoS).

const crypto = require('crypto');

const WINDOW_MS = 15 * 60 * 1000;
const IP_MAX = 5;
const ACCOUNT_MAX = 10;

function hashKey(kind, value) {
    return `${kind}:${crypto.createHash('sha256').update(String(value || '').trim().toLowerCase()).digest('hex')}`;
}

// Model is injectable for tests. Expected shape (see models.js AuthAttempt):
// findOne({key}).lean(), findOneAndUpdate(filter, update, opts), deleteMany.
async function isBlocked(Model, key, max, now = Date.now()) {
    const doc = await Model.findOne({ key }).lean();
    if (!doc) return false;
    if (new Date(doc.windowStart).getTime() + WINDOW_MS <= now) return false;
    return (doc.count || 0) >= max;
}

async function recordFailure(Model, key, now = Date.now()) {
    const doc = await Model.findOne({ key }).lean();
    if (!doc || new Date(doc.windowStart).getTime() + WINDOW_MS <= now) {
        await Model.findOneAndUpdate(
            { key },
            { $set: { key, count: 1, windowStart: new Date(now), expiresAt: new Date(now + WINDOW_MS) } },
            { upsert: true },
        );
        return 1;
    }
    const query = Model.findOneAndUpdate(
        { key },
        { $inc: { count: 1 }, $set: { expiresAt: new Date(new Date(doc.windowStart).getTime() + WINDOW_MS) } },
        { new: true },
    );
    const updated = await (query && typeof query.lean === 'function' ? query.lean() : query);
    return updated?.count || (doc.count || 0) + 1;
}

async function clearFailures(Model, keys) {
    await Model.deleteMany({ key: { $in: keys } });
}

// Returns { blocked, scope } — scope 'ip' | 'account' | null.
async function checkLoginAllowed(Model, { ip, email }, now = Date.now()) {
    if (await isBlocked(Model, hashKey('ip', ip), IP_MAX, now)) return { blocked: true, scope: 'ip' };
    if (email && await isBlocked(Model, hashKey('acct', email), ACCOUNT_MAX, now)) return { blocked: true, scope: 'account' };
    return { blocked: false, scope: null };
}

async function recordLoginFailure(Model, { ip, email }, now = Date.now()) {
    await recordFailure(Model, hashKey('ip', ip), now);
    if (email) await recordFailure(Model, hashKey('acct', email), now);
}

async function clearLoginFailures(Model, { ip, email }) {
    const keys = [hashKey('ip', ip)];
    if (email) keys.push(hashKey('acct', email));
    await clearFailures(Model, keys);
}

module.exports = {
    WINDOW_MS, IP_MAX, ACCOUNT_MAX, hashKey,
    isBlocked, recordFailure, checkLoginAllowed, recordLoginFailure, clearLoginFailures,
};
