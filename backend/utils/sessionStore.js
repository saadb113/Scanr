'use strict';

// MongoDB-backed express-session store.
//
// The default MemoryStore loses every login whenever the Node process
// restarts (nodemon saving a file, a deploy, a crash), which looks like random
// "Not authenticated / please sign in again" while you work. Sessions are small
// and this app already has MongoDB, so keep them in a `sessions` collection
// instead: logins survive restarts and only expire when the cookie does.

const session = require('express-session');

const COLLECTION = 'sessions';

function expiryOf(sess) {
    const raw = sess?.cookie?.expires;
    const date = raw ? new Date(raw) : null;
    return date && !Number.isNaN(date.getTime()) ? date : null;
}

class MongoSessionStore extends session.Store {
    constructor() {
        super();
        // Throttle sliding-expiry writes: express-session calls touch() on
        // almost every request, and one Mongo write per API poll doesn't
        // scale with many active users. A 60s refresh is plenty for a 7-day cookie.
        this._touchIntervalMs = Math.max(5000, Number(process.env.SESSION_TOUCH_INTERVAL_MS) || 60000);
        this._lastTouch = new Map();
        // Short read-through cache: every API poll otherwise does a sessions
        // lookup in addition to the user lookup. Entries are cloned and
        // invalidated on set/destroy; 5s is short enough that a logout on
        // another process could only linger for a few seconds.
        this._cacheMs = Math.max(0, Number(process.env.SESSION_CACHE_MS ?? 5000) || 0);
        this._cache = new Map();
    }

    _clone(value) {
        try { return JSON.parse(JSON.stringify(value)); } catch (_) { return value; }
    }

    collection() {
        const db = require('mongoose').connection;
        if (!db || db.readyState !== 1) throw new Error('Session store: database not connected');
        return db.collection(COLLECTION);
    }

    get(sid, callback) {
        const now = Date.now();
        const hit = this._cache.get(sid);
        if (hit && now - hit.cachedAt < this._cacheMs) {
            if (hit.expiresAt && hit.expiresAt.getTime() < now) {
                this._cache.delete(sid);
            } else {
                callback(null, this._clone(hit.session));
                return;
            }
        }
        let col;
        try { col = this.collection(); } catch (error) { callback(error); return; }
        col.findOne({ _id: sid })
            .then((doc) => {
                if (!doc) { this._cache.delete(sid); callback(null, null); return; }
                const expiresAt = doc.expiresAt ? new Date(doc.expiresAt) : null;
                if (expiresAt && expiresAt.getTime() < now) {
                    this._cache.delete(sid);
                    col.deleteOne({ _id: sid }).catch(() => {});
                    callback(null, null);
                    return;
                }
                if (this._cacheMs > 0) {
                    this._cache.set(sid, { session: this._clone(doc.session), expiresAt, cachedAt: now });
                    if (this._cache.size > 5000) {
                        const cutoff = now - Math.max(60000, this._cacheMs * 10);
                        for (const [key, entry] of this._cache) if (entry.cachedAt < cutoff) this._cache.delete(key);
                    }
                }
                callback(null, doc.session);
            })
            .catch((error) => callback(error));
    }

    set(sid, sess, callback) {
        let col;
        try { col = this.collection(); } catch (error) { callback?.(error); return; }
        const expiresAt = expiryOf(sess);
        const now = Date.now();
        this._lastTouch.set(sid, now);
        if (this._cacheMs > 0) this._cache.set(sid, { session: this._clone(sess), expiresAt, cachedAt: now });
        col.updateOne(
            { _id: sid },
            { $set: { session: sess, expiresAt, updatedAt: new Date() } },
            { upsert: true },
        )
            .then(() => callback?.(null))
            .catch((error) => callback?.(error));
    }

    touch(sid, sess, callback) {
        let col;
        try { col = this.collection(); } catch (error) { callback?.(error); return; }
        const now = Date.now();
        if (now - (this._lastTouch.get(sid) || 0) < this._touchIntervalMs) {
            callback?.(null);
            return;
        }
        this._lastTouch.set(sid, now);
        if (this._lastTouch.size > 5000) {
            const cutoff = now - Math.max(3600000, this._touchIntervalMs * 10);
            for (const [key, at] of this._lastTouch) if (at < cutoff) this._lastTouch.delete(key);
        }
        const expiresAt = expiryOf(sess);
        const cached = this._cache.get(sid);
        if (cached) this._cache.set(sid, { ...cached, expiresAt, cachedAt: now });
        col.updateOne({ _id: sid }, { $set: { expiresAt, updatedAt: new Date() } })
            .then(() => callback?.(null))
            .catch((error) => callback?.(error));
    }

    destroy(sid, callback) {
        let col;
        try { col = this.collection(); } catch (error) { callback?.(error); return; }
        this._lastTouch.delete(sid);
        this._cache.delete(sid);
        col.deleteOne({ _id: sid })
            .then(() => callback?.(null))
            .catch((error) => callback?.(error));
    }

    clear(callback) {
        let col;
        try { col = this.collection(); } catch (error) { callback?.(error); return; }
        this._lastTouch.clear();
        this._cache.clear();
        col.deleteMany({})
            .then(() => callback?.(null))
            .catch((error) => callback?.(error));
    }
}

async function ensureSessionIndexes() {
    try {
        const db = require('mongoose').connection;
        if (!db || db.readyState !== 1) return;
        // Mongo's TTL monitor clears expired session documents in the background.
        await db.collection(COLLECTION).createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0, name: 'session_ttl' });
    } catch (_) { /* the get() expiry check still rejects stale sessions */ }
}

module.exports = { MongoSessionStore, ensureSessionIndexes };
