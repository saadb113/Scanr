'use strict';

const express = require('express');
const crypto = require('crypto');
const { Notification, User, AppSettings } = require('./models');
const notifications = require('./notifications');
const { createRateLimiter } = require('./utils/security');

// SYS-15: broadcast rate limit per admin — only confirmed sends count against the quota
// (opening the confirm dialog / cancelling never consumes it).
const announcementSendLimit = createRateLimiter({
    windowMs: 10 * 60 * 1000, max: 5,
    message: 'Too many announcement broadcasts. Wait a few minutes before sending another.',
})((req) => `announce:${req.session?.userId || req.appUserId || 'anon'}`);
function limitConfirmedAnnouncements(req, res, next) {
    if (req.body?.confirm !== true) return next();
    return announcementSendLimit(req, res, next);
}

const router = express.Router();
const adminRouter = express.Router();

const OBJECT_ID_RE = /^[a-f\d]{24}$/i;

function uid(req) {
    return String(req.appUserId || req.session?.userId || '');
}

function clampInt(value, min, max, fallback) {
    const n = Number.parseInt(value, 10);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
}

// ── User routes (/api/notifications) ─────────────────────────────────────

// Lightweight unread summary for the header bell badge.
router.get('/summary', async (req, res) => {
    try {
        const userId = uid(req);
        const rows = await Notification.aggregate([
            { $match: { userId, readAt: null } },
            { $group: { _id: '$type', count: { $sum: 1 } } },
        ]);
        const byType = Object.fromEntries(notifications.TYPES.map((t) => [t, 0]));
        let unread = 0;
        for (const row of rows) {
            if (typeof row._id === 'string' && row._id in byType) byType[row._id] = row.count;
            unread += row.count;
        }
        res.json({ ok: true, unread, byType });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// Preferences: which types the user wants to receive.
router.get('/preferences', async (req, res) => {
    try {
        const preferences = await notifications.getPrefs(uid(req));
        res.json({ ok: true, preferences, types: notifications.TYPE_META });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

async function savePreferences(req, res) {
    try {
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const patch = body.preferences && typeof body.preferences === 'object' ? body.preferences : body;
        const hasAny = notifications.TYPES.some((t) => typeof patch[t] === 'boolean');
        if (!hasAny) return res.status(400).json({ error: 'No valid notification preference fields.' });
        const preferences = await notifications.setPrefs(uid(req), patch);
        res.json({ ok: true, preferences });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
}
router.put('/preferences', savePreferences);
router.post('/preferences', savePreferences);

// Paginated list with filters: ?type=&unread=1&page=&limit=
router.get('/', async (req, res) => {
    try {
        const userId = uid(req);
        const type = notifications.TYPES.includes(String(req.query.type || '')) ? String(req.query.type) : '';
        const unreadOnly = req.query.unread === '1' || req.query.unread === 'true';
        const page = clampInt(req.query.page, 1, 100000, 1);
        const limit = clampInt(req.query.limit, 1, 50, 20);
        const filter = { userId };
        if (type) filter.type = type;
        if (unreadOnly) filter.readAt = null;

        const [items, total, unread, agg] = await Promise.all([
            Notification.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
            Notification.countDocuments(filter),
            Notification.countDocuments({ userId, readAt: null }),
            Notification.aggregate([
                { $match: { userId } },
                {
                    $group: {
                        _id: '$type',
                        total: { $sum: 1 },
                        unread: { $sum: { $cond: [{ $eq: ['$readAt', null] }, 1, 0] } },
                    },
                },
            ]),
        ]);
        const counts = Object.fromEntries(notifications.TYPES.map((t) => [t, { total: 0, unread: 0 }]));
        for (const row of agg) {
            if (typeof row._id === 'string' && row._id in counts) counts[row._id] = { total: row.total, unread: row.unread };
        }
        const pages = Math.max(1, Math.ceil(total / limit));
        res.json({ ok: true, notifications: items, total, page, pages, limit, unread, counts });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// Mark everything (or one type) read.
router.post('/read-all', async (req, res) => {
    try {
        const userId = uid(req);
        const filter = { userId, readAt: null };
        const type = String(req.body?.type || '');
        if (type && notifications.TYPES.includes(type)) filter.type = type;
        const result = await Notification.updateMany(filter, { $set: { readAt: new Date() } });
        const unread = await Notification.countDocuments({ userId, readAt: null });
        res.json({ ok: true, modified: result.modifiedCount || 0, unread });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// Delete all already-read notifications.
router.delete('/read', async (req, res) => {
    try {
        const userId = uid(req);
        const result = await Notification.deleteMany({ userId, readAt: { $ne: null } });
        res.json({ ok: true, deleted: result.deletedCount || 0 });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

router.post('/:id/read', async (req, res) => {
    try {
        const id = String(req.params.id || '');
        if (!OBJECT_ID_RE.test(id)) return res.status(404).json({ error: 'Notification not found.' });
        const userId = uid(req);
        const doc = await Notification.findOne({ _id: id, userId }).lean();
        if (!doc) return res.status(404).json({ error: 'Notification not found.' });
        if (!doc.readAt) {
            await Notification.updateOne({ _id: id, userId }, { $set: { readAt: new Date() } });
            doc.readAt = new Date();
        }
        const unread = await Notification.countDocuments({ userId, readAt: null });
        res.json({ ok: true, notification: doc, unread });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

router.delete('/:id', async (req, res) => {
    try {
        const id = String(req.params.id || '');
        if (!OBJECT_ID_RE.test(id)) return res.status(404).json({ error: 'Notification not found.' });
        const userId = uid(req);
        const result = await Notification.deleteOne({ _id: id, userId });
        if (!result.deletedCount) return res.status(404).json({ error: 'Notification not found.' });
        const unread = await Notification.countDocuments({ userId, readAt: null });
        res.json({ ok: true, unread });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// ── Admin routes (/api/admin/notifications) ──────────────────────────────

function adminOnly(req, res, next) {
    if (!req.session?.userId) return res.status(403).json({ error: 'Admin only' });
    User.findById(req.session.userId).select('role').lean()
        .then((user) => {
            if (user && user.role === 'admin') { req.session.role = 'admin'; return next(); }
            return res.status(403).json({ error: 'Admin only' });
        })
        .catch(() => res.status(500).json({ error: 'Authorization check failed' }));
}
adminRouter.use(adminOnly);

// Announcement history with recipient + read counts.
adminRouter.get('/announcements', async (req, res) => {
    try {
        const announcements = await notifications.listAnnouncements(clampInt(req.query.limit, 1, 200, 100));
        res.json({ ok: true, announcements });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// Send an announcement to every eligible user.
// SYS-15: a broadcast is never sent on the first tap. Without confirm:true the route
// returns the exact recipient count so the admin UI can ask for explicit confirmation;
// only confirm:true sends, and every send is audit-logged.
adminRouter.post('/announcements', limitConfirmedAnnouncements, async (req, res) => {
    try {
        const { title, body, message, link, confirm } = req.body || {};
        if (confirm !== true) {
            const { recipients } = await notifications.announcementRecipients();
            return res.status(409).json({
                ok: false, needsConfirmation: true, recipients: recipients.length,
                error: `This announcement will be sent to ${recipients.length} user${recipients.length === 1 ? '' : 's'}. Confirm to send.`,
            });
        }
        const result = await notifications.sendAnnouncement({
            title,
            body: body !== undefined ? body : message,
            link,
            sentBy: req.session.userId,
        });
        // SYS-15: every send is audit-logged before the response. If the audit write fails
        // the broadcast already happened, so the failure is logged and reported honestly.
        let auditLogged = false;
        try {
            await AppSettings.create({
                key: `admin_audit_announcement_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
                value: JSON.stringify({ action: 'admin_announcement_sent', actorId: String(req.session.userId || ''), recipients: result.recipients ?? result.sent ?? null, title: String(title || '').slice(0, 120), at: new Date().toISOString() }),
            });
            auditLogged = true;
        } catch (e) { console.error('[announcement] audit write failed:', e.message); }
        res.json({ ok: true, auditLogged, ...result });
    } catch (e) {
        res.status(e.status || 500).json({ error: e.message });
    }
});

adminRouter.delete('/announcements/:id', async (req, res) => {
    try {
        const id = String(req.params.id || '');
        if (!OBJECT_ID_RE.test(id)) return res.status(404).json({ error: 'Announcement not found.' });
        const result = await notifications.deleteAnnouncement(id);
        if (!result.deleted) return res.status(404).json({ error: 'Announcement not found.' });
        res.json({ ok: true, ...result });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

module.exports = { router, adminRouter };
