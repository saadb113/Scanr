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
    collection() {
        const db = require('mongoose').connection;
        if (!db || db.readyState !== 1) throw new Error('Session store: database not connected');
        return db.collection(COLLECTION);
    }

    get(sid, callback) {
        let col;
        try { col = this.collection(); } catch (error) { callback(error); return; }
        col.findOne({ _id: sid })
            .then((doc) => {
                if (!doc) { callback(null, null); return; }
                const expiresAt = doc.expiresAt ? new Date(doc.expiresAt) : null;
                if (expiresAt && expiresAt.getTime() < Date.now()) {
                    col.deleteOne({ _id: sid }).catch(() => {});
                    callback(null, null);
                    return;
                }
                callback(null, doc.session);
            })
            .catch((error) => callback(error));
    }

    set(sid, sess, callback) {
        let col;
        try { col = this.collection(); } catch (error) { callback?.(error); return; }
        const expiresAt = expiryOf(sess);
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
        const expiresAt = expiryOf(sess);
        col.updateOne({ _id: sid }, { $set: { expiresAt, updatedAt: new Date() } })
            .then(() => callback?.(null))
            .catch((error) => callback?.(error));
    }

    destroy(sid, callback) {
        let col;
        try { col = this.collection(); } catch (error) { callback?.(error); return; }
        col.deleteOne({ _id: sid })
            .then(() => callback?.(null))
            .catch((error) => callback?.(error));
    }

    clear(callback) {
        let col;
        try { col = this.collection(); } catch (error) { callback?.(error); return; }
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
