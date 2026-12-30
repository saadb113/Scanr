'use strict';

// Owner authorization for private uploads [SYS-03, SYS-14, SYS-29].
//   /uploads/journal/<file> — only the owner of a JournalTrade that references it (or an admin).
//   /uploads/chat/<file>    — public-channel images: any signed-in user; private support-thread
//                             images: only the thread owner or an admin; deleted messages deny all.
//   anything else           — denied (payment screenshots are admin-only, never public).
function normalizeUploadPath(urlPath) {
    let p = String(urlPath || '');
    if (!p.startsWith('/uploads/')) return null;
    if (p.includes('\0')) return null;
    try { p = decodeURIComponent(p); } catch (_) { return null; }
    if (p.includes('\\') || p.includes('\0')) return null;
    const parts = p.split('/').filter(Boolean); // ['uploads', kind, name]
    if (parts.length !== 3 || parts[0] !== 'uploads') return null;
    const kind = parts[1]; const name = parts[2];
    if (kind === '..' || name === '..' || name === '.' || name.includes('..')) return null;
    if (!/^[A-Za-z0-9._-]+$/.test(name)) return null;
    return { kind, name, path: `/uploads/${kind}/${name}` };
}

async function authorizeUpload({ urlPath, userId, isAdmin = false, models }) {
    const info = normalizeUploadPath(urlPath);
    if (!info) return { allowed: false, reason: 'invalid_path' };
    const uid = String(userId || '');
    if (!uid) return { allowed: false, reason: 'unauthenticated' };
    if (isAdmin) return { allowed: true, kind: info.kind };
    if (info.kind === 'journal') {
        const doc = await models.JournalTrade.findOne({ userId: uid, 'screenshots.url': info.path }).select('_id').lean();
        return doc ? { allowed: true, kind: 'journal' } : { allowed: false, reason: 'not_owner' };
    }
    if (info.kind === 'chat') {
        const msg = await models.ChatMessage.findOne({ 'images.url': info.path, deletedAt: null }).select('channel supportUserId userId').lean();
        if (!msg) return { allowed: false, reason: 'not_found' };
        const isPrivate = msg.channel === 'support' || msg.supportUserId != null;
        if (isPrivate) return String(msg.supportUserId || '') === uid ? { allowed: true, kind: 'chat' } : { allowed: false, reason: 'not_thread_member' };
        return { allowed: true, kind: 'chat' };
    }
    // payments and unknown kinds: never exposed to non-admin users
    return { allowed: false, reason: 'forbidden_kind' };
}

module.exports = { normalizeUploadPath, authorizeUpload };
