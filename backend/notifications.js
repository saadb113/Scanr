'use strict';

/**
 * In-app notification service.
 *
 * One Notification document per user per notification, typed:
 *   trade | price_alert | news | announcement | calendar
 *
 * User preferences live in Settings.notifications (booleans, default true).
 * createNotification() checks the preference before inserting unless the
 * caller already filtered recipients (ignorePrefs: true).
 *
 * Announcements are broadcast by an admin: an Announcement document records
 * the message, and fan-out copies are inserted as Notification docs with
 * type 'announcement' + announcementId for every eligible user.
 */

const { Notification, Announcement, Settings, User } = require('./models');

const TYPES = ['trade', 'price_alert', 'news', 'announcement', 'calendar'];

const TYPE_META = [
    { key: 'trade',       label: 'Trades',          description: 'Bot entries/exits and terminal trade fills',               icon: 'fa-arrow-right-arrow-left' },
    { key: 'price_alert', label: 'Price alerts',    description: 'When a coin or pair reaches a price target you set',       icon: 'fa-bell' },
    { key: 'news',        label: 'Market news',     description: 'Fresh headlines from the Scanr news feed',                 icon: 'fa-newspaper' },
    { key: 'announcement', label: 'Announcements',  description: 'Product updates and messages from the Scanr team',         icon: 'fa-bullhorn' },
    { key: 'calendar',    label: 'Economic events', description: 'High-impact calendar events from your alert subscription', icon: 'fa-calendar-days' },
];

let emitToUser = null;
function setEmitter(fn) { emitToUser = typeof fn === 'function' ? fn : null; }
function emit(userId, doc) {
    try { if (emitToUser && doc) emitToUser(String(userId), doc); } catch (_) { /* realtime is best-effort */ }
}

function defaultPrefs() {
    return { trade: true, price_alert: true, news: true, announcement: true, calendar: true };
}

function normalizePrefs(raw) {
    const out = defaultPrefs();
    const src = raw && typeof raw === 'object' ? raw : {};
    for (const type of TYPES) out[type] = src[type] !== false;
    return out;
}

async function getPrefs(userId) {
    try {
        const doc = await Settings.findOne({ userId: String(userId) }).select('notifications').lean();
        return normalizePrefs(doc?.notifications);
    } catch (_) {
        return defaultPrefs();
    }
}

async function setPrefs(userId, patch) {
    const uid = String(userId);
    const set = {};
    for (const type of TYPES) {
        if (patch && typeof patch[type] === 'boolean') set[`notifications.${type}`] = patch[type];
    }
    if (Object.keys(set).length) {
        await Settings.findOneAndUpdate(
            { userId: uid },
            { $set: set },
            { upsert: true, new: true, setDefaultsOnInsert: true },
        );
    }
    return getPrefs(uid);
}

async function isTypeEnabled(userId, type) {
    if (!TYPES.includes(type)) return false;
    const prefs = await getPrefs(userId);
    return prefs[type] !== false;
}

function sanitizeLink(link) {
    const s = String(link || '').trim();
    if (!s) return '';
    // Internal routes only: single leading slash, no protocol-relative URLs, no backslash
    // (browsers treat "/\\evil.com" like "//evil.com"), no control characters.
    if (!s.startsWith('/') || s.startsWith('//')) return '';
    if (s.includes('\\') || /[\u0000-\u001f\u007f]/.test(s)) return '';
    return s.slice(0, 400);
}

function cleanText(value, max) {
    return String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, max);
}

/**
 * Create one in-app notification (optionally skipping the preference check
 * when the caller already filtered recipients).
 */
async function createNotification(userId, payload = {}) {
    try {
        const uid = String(userId || '');
        const type = payload.type;
        if (!uid || !TYPES.includes(type)) return null;
        const title = cleanText(payload.title, 220);
        if (!title) return null;
        if (!payload.ignorePrefs && !(await isTypeEnabled(uid, type))) return null;
        const doc = await Notification.create({
            userId: uid,
            type,
            title,
            body: cleanText(payload.body, 1200),
            link: sanitizeLink(payload.link),
            data: payload.data && typeof payload.data === 'object' ? payload.data : null,
            announcementId: payload.announcementId ? String(payload.announcementId) : null,
        });
        const plain = doc.toObject();
        emit(uid, plain);
        return plain;
    } catch (err) {
        console.warn('[notifications] create failed:', err.message);
        return null;
    }
}

// ── Event helpers used by the trading / alert / news pipelines ───────────

function displaySymbol(symbol) {
    const s = String(symbol || '').toUpperCase();
    if (!s) return '';
    if (s.includes('_')) return s.replace('_', '/');
    if (s.endsWith('USDT') && s.length > 4) return `${s.slice(0, -4)}/USDT`;
    return s;
}

function fmtNum(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return String(value ?? '');
    const abs = Math.abs(n);
    const digits = abs >= 1000 ? 2 : abs >= 1 ? 4 : 6;
    return n.toLocaleString('en-US', { maximumFractionDigits: digits });
}

async function notifyPriceAlert(alert, currentPrice) {
    if (!alert?.userId) return null;
    const dirWord = alert.direction === 'above' ? 'above' : 'below';
    const sym = displaySymbol(alert.symbol);
    return createNotification(alert.userId, {
        type: 'price_alert',
        title: `Price alert: ${sym} is ${dirWord} ${fmtNum(alert.targetPrice)}`,
        body: `${sym} is trading at ${fmtNum(currentPrice)} — your alert target was ${dirWord} ${fmtNum(alert.targetPrice)}.`,
        link: `/terminal?symbol=${encodeURIComponent(alert.symbol)}`,
        data: { symbol: alert.symbol, targetPrice: alert.targetPrice, price: currentPrice, direction: alert.direction, alertId: String(alert._id || '') },
    });
}

async function notifyTrade(userId, payload = {}) {
    if (!userId) return null;
    return createNotification(userId, {
        type: 'trade',
        title: payload.title || 'Trade update',
        body: payload.body || '',
        link: payload.link || '/journal',
        data: payload.data || null,
    });
}

/**
 * Turn newly synced news headlines into in-app notifications.
 * Limits to the newest `limit` fresh items per sync so a feed refresh never
 * floods the inbox; users with news turned off (or suspended) are skipped.
 */
async function notifyNewsItems(items, limit = 3) {
    try {
        const fresh = (Array.isArray(items) ? items : [])
            .filter((it) => it && it.headline)
            .sort((a, b) => new Date(b.published_at || 0).getTime() - new Date(a.published_at || 0).getTime())
            .slice(0, Math.max(1, limit));
        if (!fresh.length) return 0;
        const users = await User.find({ licenseStatus: { $ne: 'suspended' } }).select('_id').lean();
        const ids = users.map((u) => String(u._id));
        if (!ids.length) return 0;
        const disabled = await Settings.find({ userId: { $in: ids }, 'notifications.news': false }).select('userId').lean();
        const skip = new Set(disabled.map((d) => String(d.userId)));
        const recipients = ids.filter((id) => !skip.has(id));
        if (!recipients.length) return 0;
        const docs = [];
        for (const item of fresh) {
            const title = cleanText(item.headline, 200);
            if (!title) continue;
            const coins = Array.isArray(item.coins) ? item.coins.filter(Boolean) : [];
            const metaBits = [item.source_title, coins.length ? coins.join(', ') : ''].filter(Boolean).join(' · ');
            for (const userId of recipients) {
                docs.push({
                    userId,
                    type: 'news',
                    title,
                    body: metaBits,
                    link: '/economic-calendar?tab=news',
                    data: {
                        url: item.source_url || '',
                        source: item.source_title || '',
                        coins,
                        publishedAt: item.published_at || null,
                    },
                    readAt: null,
                    announcementId: null,
                });
            }
        }
        if (!docs.length) return 0;
        const inserted = await Notification.insertMany(docs, { ordered: false });
        for (const doc of inserted) emit(doc.userId, typeof doc.toObject === 'function' ? doc.toObject() : doc);
        return inserted.length;
    } catch (err) {
        console.warn('[notifications] news fan-out failed:', err.message);
        return 0;
    }
}

// ── Announcements (admin broadcast) ──────────────────────────────────────

// SYS-15: shared recipient calculation used by the confirmation preview and the send.
async function announcementRecipients() {
    const users = await User.find({ licenseStatus: { $ne: 'suspended' } }).select('_id').lean();
    const ids = users.map((u) => String(u._id));
    const disabled = ids.length
        ? await Settings.find({ userId: { $in: ids }, 'notifications.announcement': false }).select('userId').lean()
        : [];
    const skip = new Set(disabled.map((d) => String(d.userId)));
    return { ids, recipients: ids.filter((id) => !skip.has(id)) };
}

async function sendAnnouncement({ title, body, link, sentBy }) {
    const cleanTitle = cleanText(title, 120);
    const cleanBody = cleanText(body, 1000);
    const cleanLink = sanitizeLink(link);
    if (cleanTitle.length < 3) {
        const err = new Error('Title must be at least 3 characters.');
        err.status = 400; throw err;
    }
    if (cleanBody.length < 1) {
        const err = new Error('Message is required.');
        err.status = 400; throw err;
    }
    if (link && String(link).trim() && !cleanLink) {
        const err = new Error('Link must be an internal path starting with / (for example /pricing).');
        err.status = 400; throw err;
    }

    // Eligible recipients: every non-suspended user who has announcements enabled.
    const { recipients } = await announcementRecipients();

    const announcement = await Announcement.create({
        title: cleanTitle,
        body: cleanBody,
        link: cleanLink,
        sentBy: String(sentBy || ''),
        recipients: recipients.length,
    });
    if (recipients.length) {
        const docs = recipients.map((userId) => ({
            userId,
            type: 'announcement',
            title: cleanTitle,
            body: cleanBody,
            link: cleanLink,
            data: { announcementId: String(announcement._id) },
            readAt: null,
            announcementId: String(announcement._id),
        }));
        try {
            const inserted = await Notification.insertMany(docs, { ordered: false });
            for (const doc of inserted) emit(doc.userId, typeof doc.toObject === 'function' ? doc.toObject() : doc);
        } catch (err) {
            console.warn('[notifications] announcement fan-out partial failure:', err.message);
        }
    }
    return { announcement: announcement.toObject(), recipients: recipients.length };
}

async function listAnnouncements(limit = 100) {
    const list = await Announcement.find({}).sort({ createdAt: -1 }).limit(Math.min(200, Math.max(1, limit))).lean();
    if (!list.length) return [];
    const ids = list.map((a) => String(a._id));
    const stats = await Notification.aggregate([
        { $match: { announcementId: { $in: ids } } },
        {
            $group: {
                _id: '$announcementId',
                total: { $sum: 1 },
                read: { $sum: { $cond: [{ $ne: ['$readAt', null] }, 1, 0] } },
            },
        },
    ]);
    const byId = new Map(stats.map((s) => [String(s._id), s]));
    return list.map((a) => {
        const st = byId.get(String(a._id));
        return {
            ...a,
            recipients: st ? st.total : (a.recipients || 0),
            read: st ? st.read : 0,
        };
    });
}

async function deleteAnnouncement(id) {
    const sid = String(id || '');
    const res = await Announcement.deleteOne({ _id: sid }).catch(() => ({ deletedCount: 0 }));
    const removed = await Notification.deleteMany({ announcementId: sid }).catch(() => ({ deletedCount: 0 }));
    return { deleted: res.deletedCount || 0, notificationsRemoved: removed.deletedCount || 0 };
}

module.exports = {
    TYPES,
    TYPE_META,
    defaultPrefs,
    normalizePrefs,
    sanitizeLink,
    getPrefs,
    setPrefs,
    isTypeEnabled,
    createNotification,
    setEmitter,
    displaySymbol,
    notifyPriceAlert,
    notifyTrade,
    notifyNewsItems,
    announcementRecipients,
    sendAnnouncement,
    listAnnouncements,
    deleteAnnouncement,
};
