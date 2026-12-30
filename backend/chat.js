'use strict';

/**
 * Scanr Community chat.
 *
 * Channels: general, announcements, what's new, introductions, news, economic
 * calendar, feedback, feature requests + a private support thread per user.
 * Public channels are readable by every signed-in user; posting is open in the
 * community channels and admin-only in the read-only broadcast channels.
 * Support threads are visible only to the user who owns them and to admins.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { ChatMessage, ChatRead, User, Settings, AppSettings, JournalTrade } = require('./models');

const MAX_BODY = 2000;
const PAGE_DEFAULT = 50;
const PAGE_MAX = 100;
const MAX_IMAGES = 4;
const IMAGE_MAX_BYTES = 3 * 1024 * 1024;
const CHAT_UPLOAD_DIR = path.join(__dirname, 'uploads', 'chat');
fs.mkdirSync(CHAT_UPLOAD_DIR, { recursive: true });
// Images uploaded from a composer live here briefly until their message is sent.
const pendingUploads = new Map();
const OBJECT_ID_RE = /^[a-f\d]{24}$/i;

const CHANNELS = [
    { id: 'announcements', name: 'Announcements', group: 'Welcome', icon: 'fa-bullhorn', desc: 'Official Scanr announcements and important updates.', postRoles: ['admin'], readOnlyNote: 'Announcements are posted by the Scanr team.' },
    { id: 'whats-new', name: "What's New", group: 'Welcome', icon: 'fa-sparkles', desc: 'New features, improvements and fixes shipped to Scanr.', postRoles: ['admin'], readOnlyNote: "What's New is posted by the Scanr team." },
    { id: 'introductions', name: 'Introductions', group: 'Welcome', icon: 'fa-hand', desc: 'New here? Say hello and tell us how you trade.' },
    { id: 'general', name: 'General', group: 'Community', icon: 'fa-comments', desc: 'Talk trading, charts, setups and everything Scanr.' },
    { id: 'feedback', name: 'Feedback', group: 'Community', icon: 'fa-comment-dots', desc: 'Tell us how Scanr is working for you.' },
    { id: 'feature-requests', name: 'Feature Requests', group: 'Community', icon: 'fa-lightbulb', desc: 'Ideas and requests for new features — react to vote.' },
];
const CHANNEL_IDS = new Set(CHANNELS.map((c) => c.id));
const SUPPORT = {
    id: 'support', name: 'Private Support', group: 'Support', icon: 'fa-lock',
    desc: 'Private chat with the Scanr team — only you and admins can see it.',
    private: true, readOnly: false,
};
const GROUPS = ['Welcome', 'Community'];

// Emoji reactions shown in the picker (real emoji characters, not icon fonts).
const REACTIONS = [
    { key: 'like', emoji: '👍', label: 'Like' },
    { key: 'fire', emoji: '🔥', label: 'Fire' },
    { key: 'heart', emoji: '❤️', label: 'Love' },
    { key: 'laugh', emoji: '😂', label: 'Haha' },
    { key: 'wow', emoji: '😮', label: 'Wow' },
    { key: 'target', emoji: '🎯', label: 'Bullseye' },
    { key: 'rocket', emoji: '🚀', label: 'Rocket' },
    { key: 'clap', emoji: '👏', label: 'Clap' },
];
const REACTION_KEYS = new Set(REACTIONS.map((r) => r.key));
const REACTION_ORDER = new Map(REACTIONS.map((r, i) => [r.key, i]));

const PNL_PERIODS = {
    '7d': { days: 7, label: 'Last 7 days' },
    '30d': { days: 30, label: 'Last 30 days' },
    '90d': { days: 90, label: 'Last 90 days' },
    'all': { days: null, label: 'All time' },
};

function channelById(id) { return CHANNELS.find((c) => c.id === id) || null; }

function canPostInChannel(channel, isAdmin) {
    if (!channel) return false;
    if (!channel.postRoles || !channel.postRoles.length) return true;
    return isAdmin || channel.postRoles.includes('user');
}

function publicAuthorName(user) {
    const first = String(user?.firstName || '').trim();
    const last = String(user?.lastName || '').trim();
    if (!first) return 'Scanr user';
    return `${first}${last ? ` ${last[0].toUpperCase()}.` : ''}`;
}

/** Batch-resolve author display names (profile display name first, then First L.). */
async function loadAuthors(ids) {
    const real = [...new Set((ids || []).map(String).filter((id) => id && id !== 'system'))];
    const map = new Map();
    if (!real.length) return map;
    const [users, settings] = await Promise.all([
        User.find({ _id: { $in: real } }).select('firstName lastName').lean().catch(() => []),
        Settings.find({ userId: { $in: real } }).select('userId displayName firstName lastName').lean().catch(() => []),
    ]);
    const settingBy = new Map(settings.map((s) => [String(s.userId), s]));
    for (const u of users) {
        const s = settingBy.get(String(u._id)) || null;
        const first = String(s?.firstName || u.firstName || '').trim();
        const last = String(s?.lastName || u.lastName || '').trim();
        const display = String(s?.displayName || '').trim();
        const name = display || (first ? `${first}${last ? ` ${last[0].toUpperCase()}.` : ''}` : 'Scanr user');
        map.set(String(u._id), name);
    }
    return map;
}

function cleanText(raw) {
    return String(raw ?? '')
        .replace(/\r\n?/g, '\n')
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
        .trim();
}

function escapeRegex(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

function summarizeReactions(list, viewerId) {
    const by = new Map();
    for (const r of list || []) {
        if (!r || !REACTION_KEYS.has(r.key)) continue;
        const cur = by.get(r.key) || { key: r.key, count: 0, mine: false };
        cur.count += 1;
        if (viewerId && r.userId === viewerId) cur.mine = true;
        by.set(r.key, cur);
    }
    return [...by.values()].sort((a, b) => (REACTION_ORDER.get(a.key) ?? 99) - (REACTION_ORDER.get(b.key) ?? 99));
}

function formatMessage(doc, { authors, viewerId, viewerIsAdmin, stats = null } = {}) {
    const isSupport = doc.channel === 'support';
    const isSystem = doc.userId === 'system';
    const deleted = !!doc.deletedAt;
    const authorName = isSystem
        ? (doc.authorName || 'Scanr Team')
        : (authors?.get(String(doc.userId)) || doc.authorName || 'Scanr user');
    const images = deleted ? [] : (Array.isArray(doc.images) ? doc.images : []).map((img) => ({
        id: String(img.id || ''),
        url: String(img.url || ''),
        name: String(img.name || 'Image'),
        width: img.width || null,
        height: img.height || null,
        size: img.size || null,
        mime: img.mime || '',
    }));
    return {
        id: String(doc._id),
        channel: doc.channel,
        supportUserId: isSupport ? String(doc.supportUserId) : undefined,
        userId: String(doc.userId),
        authorName,
        authorRole: doc.authorRole === 'admin' ? 'admin' : 'user',
        kind: doc.kind || 'text',
        body: deleted ? '' : (doc.body || ''),
        pnl: deleted ? null : (doc.pnl || null),
        trade: deleted ? null : (doc.trade || null),
        images,
        parentId: doc.parentId ? String(doc.parentId) : null,
        replyCount: Number(stats?.count) || 0,
        lastReplyAt: stats?.lastReplyAt || null,
        reactions: deleted ? [] : summarizeReactions(doc.reactions, viewerId),
        createdAt: doc.createdAt,
        deletedAt: doc.deletedAt || null,
        mine: String(doc.userId) === String(viewerId),
        canDelete: !deleted && (!!viewerIsAdmin || String(doc.userId) === String(viewerId)),
    };
}

/** Reply counts and last-reply times for a set of root messages. */
async function loadThreadStats(ids) {
    const list = (ids || []).map(String).filter(Boolean);
    const map = new Map();
    if (!list.length) return map;
    const rows = await ChatMessage.aggregate([
        { $match: { parentId: { $in: list }, deletedAt: null } },
        { $group: { _id: '$parentId', count: { $sum: 1 }, lastReplyAt: { $max: '$createdAt' } } },
    ]);
    for (const row of rows) map.set(String(row._id), { count: row.count, lastReplyAt: row.lastReplyAt });
    return map;
}

function canSeeMessage(doc, viewer) {
    if (!doc) return false;
    if (doc.channel !== 'support') return true;
    return !!viewer.isAdmin || String(doc.supportUserId) === String(viewer.id);
}

async function listMessages({ viewer, channel, supportUserId = null, before = null, limit = PAGE_DEFAULT, q = '' } = {}) {
    const lim = Math.min(PAGE_MAX, Math.max(1, Number(limit) || PAGE_DEFAULT));
    const filter = {};
    if (channel === 'support') {
        if (!supportUserId) return { ok: false, status: 400, error: 'Choose a support conversation.' };
        filter.channel = 'support';
        filter.supportUserId = String(supportUserId);
    } else {
        if (!CHANNEL_IDS.has(channel)) return { ok: false, status: 404, error: 'Channel not found.' };
        filter.channel = channel;
        filter.supportUserId = null;
    }
    // Thread replies live in their own panel, not in the channel timeline.
    filter.parentId = null;
    const query = String(q || '').trim().slice(0, 80);
    if (query) {
        filter.deletedAt = null;
        filter.kind = 'text';
        filter.body = new RegExp(escapeRegex(query), 'i');
    }
    if (before) {
        const d = new Date(before);
        if (!Number.isNaN(d.getTime())) filter.createdAt = { $lt: d };
    }
    const docs = await ChatMessage.find(filter).sort({ createdAt: -1, _id: -1 }).limit(lim + 1).lean();
    const hasMore = docs.length > lim;
    const page = docs.slice(0, lim).reverse();
    const [authors, statsBy] = await Promise.all([
        loadAuthors(page.map((d) => d.userId)),
        loadThreadStats(page.map((d) => d._id)),
    ]);
    const messages = page.map((d) => formatMessage(d, {
        authors, viewerId: String(viewer.id), viewerIsAdmin: !!viewer.isAdmin,
        stats: statsBy.get(String(d._id)) || null,
    }));
    return { ok: true, messages, hasMore };
}

async function hydrateOne(doc, viewer) {
    const raw = doc.toObject ? doc.toObject() : doc;
    const [authors, statsBy] = await Promise.all([
        loadAuthors([raw.userId]),
        loadThreadStats([String(raw._id)]),
    ]);
    return formatMessage(raw, {
        authors, viewerId: String(viewer.id), viewerIsAdmin: !!viewer.isAdmin,
        stats: statsBy.get(String(raw._id)) || null,
    });
}

/** A root message with its full reply list, oldest first. */
async function getThread({ viewer, messageId } = {}) {
    let doc = await getMessageDoc(messageId);
    if (!doc) return { ok: false, status: 404, error: 'Message not found.' };
    if (doc.parentId) {
        doc = await getMessageDoc(doc.parentId);
        if (!doc) return { ok: false, status: 404, error: 'Message not found.' };
    }
    if (!canSeeMessage(doc, viewer)) return { ok: false, status: 403, error: 'You cannot access this conversation.' };
    const rootId = String(doc._id);
    const replyDocs = await ChatMessage.find({ parentId: rootId }).sort({ createdAt: 1, _id: 1 }).limit(300).lean();
    const activeReplies = replyDocs.filter((r) => !r.deletedAt);
    const stats = {
        count: activeReplies.length,
        lastReplyAt: activeReplies.length ? activeReplies[activeReplies.length - 1].createdAt : null,
    };
    const authors = await loadAuthors([String(doc.userId), ...replyDocs.map((r) => r.userId)]);
    const base = { authors, viewerId: String(viewer.id), viewerIsAdmin: !!viewer.isAdmin };
    const root = formatMessage(doc.toObject ? doc.toObject() : doc, { ...base, stats });
    const replies = replyDocs.map((r) => formatMessage(r, base));
    return { ok: true, root, replies };
}

// ---------------------------------------------------------------------------
// Chat image uploads: composer uploads a compressed data URL, the message then
// references the returned id. Files are streamed back only through the
// authorized /api/chat/media/:id route (so private support images stay private).

function detectImageType(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;
    if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return { ext: 'png', mime: 'image/png' };
    if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return { ext: 'jpg', mime: 'image/jpeg' };
    if (buffer.slice(0, 4).toString('ascii') === 'RIFF' && buffer.slice(8, 12).toString('ascii') === 'WEBP') return { ext: 'webp', mime: 'image/webp' };
    if (buffer.slice(0, 6).toString('ascii') === 'GIF89a' || buffer.slice(0, 6).toString('ascii') === 'GIF87a') return { ext: 'gif', mime: 'image/gif' };
    return null;
}

function decodeImageDataUrl(dataUrl) {
    const raw = String(dataUrl || '');
    if (raw.length > 5 * 1024 * 1024) return null;
    const marker = raw.indexOf('base64,');
    if (marker < 0) return null;
    if (!/^data:image\/(png|jpe?g|webp|gif);/i.test(raw.slice(0, marker + 1))) return null;
    const base64 = raw.slice(marker + 7).replace(/[^A-Za-z0-9+/=]/g, '');
    if (!base64) return null;
    const buffer = Buffer.from(base64, 'base64');
    if (buffer.length < 64 || buffer.length > IMAGE_MAX_BYTES) return null;
    const type = detectImageType(buffer);
    if (!type) return null;
    return { buffer, ...type };
}

const imageExtFromMime = (mime) => ({ 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' }[mime] || 'png');
const clampDim = (v) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? Math.min(10000, Math.round(n)) : null;
};

function sweepPendingUploads() {
    const cutoff = Date.now() - 60 * 60 * 1000;
    for (const [id, up] of pendingUploads) {
        if (up.createdAt > cutoff) continue;
        pendingUploads.delete(id);
        try { fs.unlinkSync(path.join(CHAT_UPLOAD_DIR, up.file)); } catch (_) { /* already gone */ }
    }
}

function saveChatImage({ dataUrl, ownerId, name = '', width = null, height = null } = {}) {
    sweepPendingUploads();
    const decoded = decodeImageDataUrl(dataUrl);
    if (!decoded) return { ok: false, status: 400, error: 'Image must be a PNG, JPG, WebP or GIF under 3 MB.' };
    const id = crypto.randomBytes(12).toString('hex');
    const file = `${id}.${decoded.ext}`;
    fs.writeFileSync(path.join(CHAT_UPLOAD_DIR, file), decoded.buffer);
    const cleanName = String(name || '').replace(/[^\w.\- ]/g, '').trim().slice(0, 120) || `image.${decoded.ext}`;
    const meta = {
        id,
        url: `/api/chat/media/${id}`,
        name: cleanName,
        width: clampDim(width),
        height: clampDim(height),
        size: decoded.buffer.length,
        mime: decoded.mime,
    };
    pendingUploads.set(id, { ...meta, ownerId: String(ownerId), file, createdAt: Date.now() });
    return { ok: true, image: meta };
}

function resolvePendingImages(imageIds, ownerId) {
    if (imageIds == null) return { ok: true, images: [] };
    if (!Array.isArray(imageIds)) return { ok: false, status: 400, error: 'Invalid image list.' };
    if (imageIds.length > MAX_IMAGES) return { ok: false, status: 400, error: `You can attach up to ${MAX_IMAGES} images per message.` };
    const images = [];
    const seen = new Set();
    for (const raw of imageIds) {
        const id = String(raw || '');
        if (!OBJECT_ID_RE.test(id)) return { ok: false, status: 400, error: 'Image upload expired — please attach it again.' };
        if (seen.has(id)) continue;
        seen.add(id);
        const up = pendingUploads.get(id);
        if (!up || up.ownerId !== String(ownerId)) return { ok: false, status: 400, error: 'Image upload expired — please attach it again.' };
        images.push({ id: up.id, url: up.url, name: up.name, width: up.width, height: up.height, size: up.size, mime: up.mime });
    }
    return { ok: true, images };
}

function releasePendingImages(images, ownerId) {
    for (const img of images || []) {
        const up = pendingUploads.get(img.id);
        if (up && up.ownerId === String(ownerId)) pendingUploads.delete(img.id);
    }
}

const clampNum = (v, min, max) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return 0;
    return Math.min(max, Math.max(min, n));
};
const validDate = (v) => {
    if (v == null || v === '') return null;
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

/** Validate a trade P&L card shared from the terminal before it enters chat. */
function sanitizeTradeCard(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const rawSymbol = String(raw.symbol || '').trim().toUpperCase();
    if (!/^[A-Z0-9_/.-]{2,20}$/.test(rawSymbol)) return null;
    const symbol = rawSymbol;
    const displaySymbol = String(raw.displaySymbol || symbol).toUpperCase().replace(/[^A-Z0-9_/.-]/g, '').slice(0, 24)
        || symbol.replace(/USDT$/i, '/USDT').replace('_', '/');
    const status = raw.status === 'open' ? 'open' : 'closed';
    const side = /short|sell/i.test(String(raw.side || '')) ? 'SHORT' : 'LONG';
    return {
        status,
        symbol,
        displaySymbol,
        side,
        market: String(raw.market || 'Binance Futures').replace(/[<>]/g, '').trim().slice(0, 40) || 'Binance Futures',
        currency: String(raw.currency || 'USDT').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8) || 'USDT',
        leverage: Math.round(clampNum(raw.leverage ?? 1, 1, 125)),
        entryPrice: clampNum(raw.entryPrice, 0, 1e12),
        exitPrice: clampNum(raw.exitPrice, 0, 1e12),
        markPrice: clampNum(raw.markPrice, 0, 1e12),
        pnl: clampNum(raw.pnl, -1e12, 1e12),
        pnlPct: clampNum(raw.pnlPct, -1e6, 1e6),
        qty: clampNum(raw.qty, 0, 1e15),
        fees: clampNum(raw.fees, 0, 1e12),
        openedAt: validDate(raw.openedAt),
        closedAt: validDate(raw.closedAt),
        closeReason: String(raw.closeReason || '').replace(/[^a-z_]/gi, '').slice(0, 20),
    };
}

async function getChatMediaMeta({ viewer, id } = {}) {
    const safeId = String(id || '');
    if (!OBJECT_ID_RE.test(safeId)) return null;
    const doc = await ChatMessage.findOne({ 'images.id': safeId, deletedAt: null }).lean();
    if (!doc) return null;
    if (!canSeeMessage(doc, viewer)) return { forbidden: true };
    const img = (doc.images || []).find((i) => i.id === safeId);
    if (!img) return null;
    const file = `${safeId}.${imageExtFromMime(img.mime)}`;
    const filePath = path.join(CHAT_UPLOAD_DIR, file);
    if (!fs.existsSync(filePath)) return null;
    return { filePath, mime: img.mime || 'application/octet-stream' };
}

async function createMessage({ user, channel, supportUserId = null, body = '', kind = 'text', period = '30d', trade = null, parentId = null, imageIds = [] } = {}) {
    const viewerIsAdmin = user.role === 'admin';
    const uid = String(user._id);
    let targetChannel = String(channel || '');
    let owner = null;
    let rootDoc = null;

    if (parentId) {
        // Thread reply: the root decides the channel and who can see it.
        rootDoc = await getMessageDoc(parentId);
        if (rootDoc && rootDoc.parentId) rootDoc = await getMessageDoc(rootDoc.parentId);
        if (!rootDoc) return { ok: false, status: 404, error: 'The message you are replying to was not found.' };
        if (!canSeeMessage(rootDoc, { id: uid, isAdmin: viewerIsAdmin })) return { ok: false, status: 403, error: 'You cannot access this conversation.' };
        if (rootDoc.deletedAt) return { ok: false, status: 400, error: 'You cannot reply to a deleted message.' };
        targetChannel = rootDoc.channel;
        owner = targetChannel === 'support' ? String(rootDoc.supportUserId) : null;
        if (targetChannel !== 'support') {
            const ch = channelById(targetChannel);
            if (!ch) return { ok: false, status: 404, error: 'Channel not found.' };
            if (!canPostInChannel(ch, viewerIsAdmin)) return { ok: false, status: 403, error: ch.readOnlyNote || 'Only admins can post in this channel.' };
        }
    } else if (targetChannel === 'support') {
        owner = supportUserId ? String(supportUserId) : uid;
        if (!OBJECT_ID_RE.test(owner)) return { ok: false, status: 400, error: 'Choose a support conversation.' };
        if (owner !== uid) {
            if (!viewerIsAdmin) return { ok: false, status: 403, error: 'You can only open your own support chat.' };
            const exists = await User.exists({ _id: owner });
            if (!exists) return { ok: false, status: 404, error: 'User not found.' };
        }
    } else {
        const ch = channelById(targetChannel);
        if (!ch) return { ok: false, status: 404, error: 'Channel not found.' };
        if (!canPostInChannel(ch, viewerIsAdmin)) return { ok: false, status: 403, error: ch.readOnlyNote || 'Only admins can post in this channel.' };
    }

    const rootId = rootDoc ? String(rootDoc._id) : null;
    let doc;
    if (kind === 'trade') {
        const card = sanitizeTradeCard(trade);
        if (!card) return { ok: false, status: 400, error: 'This trade P&L card could not be shared.' };
        doc = await ChatMessage.create({
            channel: targetChannel === 'support' ? 'support' : targetChannel,
            supportUserId: targetChannel === 'support' ? owner : null,
            userId: uid,
            authorName: publicAuthorName(user),
            authorRole: viewerIsAdmin ? 'admin' : 'user',
            body: '',
            kind: 'trade',
            pnl: null,
            trade: card,
            parentId: rootId,
            images: [],
        });
    } else if (kind === 'pnl') {
        const key = PNL_PERIODS[period] ? period : '30d';
        const payload = await computePnlShare(uid, key);
        if (!payload.closed) return { ok: false, status: 400, error: 'No closed trades in your journal for this period yet.' };
        doc = await ChatMessage.create({
            channel: targetChannel === 'support' ? 'support' : targetChannel,
            supportUserId: targetChannel === 'support' ? owner : null,
            userId: uid,
            authorName: publicAuthorName(user),
            authorRole: viewerIsAdmin ? 'admin' : 'user',
            body: '',
            kind: 'pnl',
            pnl: payload,
            parentId: null,
            images: [],
        });
    } else {
        const imgRes = resolvePendingImages(imageIds, uid);
        if (!imgRes.ok) return { ok: false, status: imgRes.status || 400, error: imgRes.error };
        const images = imgRes.images;
        const text = cleanText(body);
        if (!text && !images.length) return { ok: false, status: 400, error: 'Write a message first.' };
        if (text.length > MAX_BODY) return { ok: false, status: 400, error: `Messages can be up to ${MAX_BODY} characters.` };
        doc = await ChatMessage.create({
            channel: targetChannel === 'support' ? 'support' : targetChannel,
            supportUserId: targetChannel === 'support' ? owner : null,
            userId: uid,
            authorName: publicAuthorName(user),
            authorRole: viewerIsAdmin ? 'admin' : 'user',
            body: text,
            kind: 'text',
            parentId: rootId,
            images,
        });
        if (images.length) releasePendingImages(images, uid);
    }
    const message = await hydrateOne(doc.toObject ? doc.toObject() : doc, { id: uid, isAdmin: viewerIsAdmin });
    return { ok: true, message };
}

async function getMessageDoc(id) {
    if (!OBJECT_ID_RE.test(String(id || ''))) return null;
    return ChatMessage.findById(id);
}

async function toggleReaction({ viewer, messageId, key } = {}) {
    if (!REACTION_KEYS.has(key)) return { ok: false, status: 400, error: 'Unknown reaction.' };
    const doc = await getMessageDoc(messageId);
    if (!doc) return { ok: false, status: 404, error: 'Message not found.' };
    if (!canSeeMessage(doc, viewer)) return { ok: false, status: 403, error: 'You cannot access this conversation.' };
    if (doc.deletedAt) return { ok: false, status: 400, error: 'This message was deleted.' };
    const idx = doc.reactions.findIndex((r) => r.key === key && r.userId === String(viewer.id));
    if (idx >= 0) doc.reactions.splice(idx, 1);
    else doc.reactions.push({ key, userId: String(viewer.id) });
    await doc.save();
    const message = await hydrateOne(doc.toObject(), viewer);
    return { ok: true, message };
}

async function deleteMessage({ viewer, messageId } = {}) {
    const doc = await getMessageDoc(messageId);
    if (!doc) return { ok: false, status: 404, error: 'Message not found.' };
    if (!canSeeMessage(doc, viewer)) return { ok: false, status: 403, error: 'You cannot access this conversation.' };
    if (!viewer.isAdmin && String(doc.userId) !== String(viewer.id)) {
        return { ok: false, status: 403, error: 'Only the author or an admin can delete this message.' };
    }
    if (!doc.deletedAt) {
        const oldImages = Array.isArray(doc.images) ? doc.images.map((i) => ({ id: i.id, mime: i.mime })) : [];
        doc.deletedAt = new Date();
        doc.deletedBy = String(viewer.id);
        doc.body = '';
        doc.pnl = null;
        doc.trade = null;
        doc.images = [];
        doc.reactions = [];
        await doc.save();
        for (const img of oldImages) {
            try { fs.unlinkSync(path.join(CHAT_UPLOAD_DIR, `${img.id}.${imageExtFromMime(img.mime)}`)); } catch (_) { /* already gone */ }
        }
    }
    const message = await hydrateOne(doc.toObject(), viewer);
    return { ok: true, message };
}

/** Tokenise a message body into plain text + safe links. */
function linkifyParts(body) {
    const text = String(body || '');
    const re = /(https?:\/\/[^\s<>"']+)/gi;
    const parts = [];
    let last = 0; let m;
    while ((m = re.exec(text))) {
        if (m.index > last) parts.push({ type: 'text', text: text.slice(last, m.index) });
        let url = m[0].replace(/[),.;!?]+$/, '');
        const trailing = m[0].slice(url.length);
        parts.push({ type: 'link', text: url });
        if (trailing) parts.push({ type: 'text', text: trailing });
        last = m.index + m[0].length;
    }
    if (last < text.length) parts.push({ type: 'text', text: text.slice(last) });
    return parts;
}

async function markRead(userId, scope) {
    if (!userId || !scope) return;
    try {
        await ChatRead.findOneAndUpdate(
            { userId: String(userId), scope: String(scope) },
            { $set: { lastReadAt: new Date() } },
            { upsert: true }
        );
    } catch (_) { /* best effort */ }
}

async function unreadCount({ viewerId, channel, supportUserId = null, since = null }) {
    const filter = {
        channel,
        supportUserId: supportUserId ? String(supportUserId) : null,
        deletedAt: null,
        userId: { $ne: String(viewerId) },
    };
    if (since) filter.createdAt = { $gt: since };
    return ChatMessage.countDocuments(filter);
}

async function getAdminThreads(viewer, readsIn = null) {
    const viewerId = String(viewer.id);
    const rows = await ChatMessage.aggregate([
        { $match: { channel: 'support', supportUserId: { $ne: null } } },
        { $sort: { createdAt: -1, _id: -1 } },
        {
            $group: {
                _id: '$supportUserId',
                lastAt: { $first: '$createdAt' },
                lastBody: { $first: '$body' },
                lastKind: { $first: '$kind' },
                lastDeletedAt: { $first: '$deletedAt' },
                lastAuthorRole: { $first: '$authorRole' },
                total: { $sum: 1 },
            },
        },
        { $sort: { lastAt: -1 } },
        { $limit: 100 },
    ]);
    if (!rows.length) return [];
    const [authors, reads] = await Promise.all([
        loadAuthors(rows.map((r) => r._id)),
        readsIn || ChatRead.find({ userId: viewerId, scope: { $regex: '^support:' } }).lean(),
    ]);
    const readBy = new Map(reads.filter((r) => String(r.scope).startsWith('support:')).map((r) => [r.scope, r.lastReadAt]));
    // Counts run in parallel — an admin inbox with many threads must stay fast.
    const unreadList = await Promise.all(rows.map((row) => {
        const uid = String(row._id);
        return unreadCount({ viewerId, channel: 'support', supportUserId: uid, since: readBy.get(`support:${uid}`) || null });
    }));
    return rows.map((row, i) => {
        const uid = String(row._id);
        const preview = row.lastDeletedAt
            ? 'Message deleted'
            : row.lastKind === 'trade'
                ? 'Shared a trade P&L card'
                : row.lastKind === 'pnl'
                ? 'Shared a P&L card'
                : String(row.lastBody || '').replace(/\s+/g, ' ').trim().slice(0, 90);
        return {
            userId: uid,
            name: authors.get(uid) || 'Scanr user',
            lastAt: row.lastAt,
            preview,
            total: row.total,
            unread: unreadList[i],
            lastFromAdmin: row.lastAuthorRole === 'admin',
        };
    });
}

async function listChannelsMeta(viewer) {
    const viewerId = String(viewer.id);
    const [reads, authors] = await Promise.all([
        ChatRead.find({ userId: viewerId }).lean(),
        loadAuthors([viewerId]),
    ]);
    const readBy = new Map(reads.map((r) => [r.scope, r.lastReadAt]));
    const channels = await Promise.all(CHANNELS.map(async (ch) => {
        const unread = await unreadCount({ viewerId, channel: ch.id, supportUserId: null, since: readBy.get(ch.id) || null });
        const canPost = canPostInChannel(ch, !!viewer.isAdmin);
        return {
            id: ch.id, name: ch.name, group: ch.group, icon: ch.icon, desc: ch.desc,
            readOnly: !canPost,
            readOnlyNote: !canPost ? (ch.readOnlyNote || 'Only admins can post here.') : '',
            unread,
        };
    }));
    let supportUnread = 0;
    let threads = [];
    if (viewer.isAdmin) {
        threads = await getAdminThreads(viewer, reads);
    } else {
        supportUnread = await unreadCount({ viewerId, channel: 'support', supportUserId: viewerId, since: readBy.get('support') || null });
    }
    return {
        ok: true,
        channels,
        groups: GROUPS,
        support: { ...SUPPORT, unread: supportUnread },
        threads,
        reactions: REACTIONS,
        me: { id: viewerId, name: authors.get(viewerId) || 'You', role: viewer.isAdmin ? 'admin' : 'user' },
    };
}

/** Aggregate the caller's closed journal trades for a P&L share card. */
async function computePnlShare(userId, periodKey = '30d') {
    const key = PNL_PERIODS[periodKey] ? periodKey : '30d';
    const { days, label } = PNL_PERIODS[key];
    const filter = { userId: String(userId), status: 'closed' };
    if (days) filter.closedAt = { $gte: new Date(Date.now() - days * 24 * 3600 * 1000) };
    const docs = await JournalTrade.find(filter).select('pnl closedAt').lean();
    const pnls = docs.map((d) => Number(d.pnl) || 0);
    const wins = pnls.filter((p) => p > 0).length;
    const losses = pnls.filter((p) => p < 0).length;
    const netPnl = Math.round(pnls.reduce((a, b) => a + b, 0) * 100) / 100;
    return {
        period: key,
        label,
        closed: pnls.length,
        wins,
        losses,
        winRate: pnls.length ? Math.round((wins / pnls.length) * 1000) / 10 : null,
        netPnl,
        bestTrade: pnls.length ? Math.max(...pnls) : null,
        worstTrade: pnls.length ? Math.min(...pnls) : null,
        unit: 'USDT',
    };
}

/** One-time welcome posts in the broadcast channels. */
async function ensureSeed() {
    const flag = await AppSettings.findOne({ key: 'chatSeedVersion' }).lean();
    if (flag?.value === '1') return;
    const existing = await ChatMessage.countDocuments({});
    if (existing === 0) {
        await ChatMessage.insertMany([
            {
                channel: 'announcements', supportUserId: null, userId: 'system', authorName: 'Scanr Team', authorRole: 'admin', kind: 'text',
                body: "Welcome to the Scanr community!\n\nThis is where the team shares product announcements, what's new and market notes — and where traders talk setups, ask questions and share their P&L.\n\nNew here? Say hello in #Introductions. Have a question or idea? Post in #General, #Feedback or #Feature Requests. For anything private, message the team in Private Support — only you and the admins can see it.",
            },
            {
                channel: 'whats-new', supportUserId: null, userId: 'system', authorName: 'Scanr Team', authorRole: 'admin', kind: 'text',
                body: "What's New\n\nEvery Scanr release, improvement and fix lands here first. Check back often — new features ship regularly.",
            },
        ]);
    }
    await AppSettings.findOneAndUpdate({ key: 'chatSeedVersion' }, { $set: { value: '1' } }, { upsert: true });
}

module.exports = {
    MAX_BODY,
    MAX_IMAGES,
    IMAGE_MAX_BYTES,
    CHANNELS,
    CHANNEL_IDS,
    SUPPORT,
    GROUPS,
    REACTIONS,
    REACTION_KEYS,
    PNL_PERIODS,
    channelById,
    canPostInChannel,
    publicAuthorName,
    loadAuthors,
    cleanText,
    summarizeReactions,
    formatMessage,
    sanitizeTradeCard,
    loadThreadStats,
    getThread,
    detectImageType,
    decodeImageDataUrl,
    saveChatImage,
    resolvePendingImages,
    releasePendingImages,
    getChatMediaMeta,
    canSeeMessage,
    linkifyParts,
    listMessages,
    createMessage,
    getMessageDoc,
    toggleReaction,
    deleteMessage,
    markRead,
    unreadCount,
    getAdminThreads,
    listChannelsMeta,
    computePnlShare,
    ensureSeed,
};
