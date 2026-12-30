'use strict';

// Admin user-deletion cascade [BOT-06].
// Order is deliberate and fail-closed:
//   1. stop every trading system the user owns (strategy / DCA / grids / retired legacy state)
//      and cancel bot resting orders. If any stop/cancel fails, the whole deletion is ABORTED
//      before a single DB record is removed, so an exchange position is never orphaned.
//   2. collect upload file URLs referenced by the user's journals/chat, then delete every
//      user-owned collection (all models exposing a userId path) plus support-thread replies.
//   3. revoke the session token and delete the User last.
//   4. remove the referenced upload files (best effort; failures are reported, not hidden).
//   5. write an audit entry.

const UNLINK_SAFE = /^\/uploads\/(journal|chat)\/([A-Za-z0-9._-]+)$/;

async function deleteUserCascade({ user, models, services = {}, audit = null }) {
    if (!user) { const e = new Error('User not found'); e.code = 'NOT_FOUND'; throw e; }
    if (user.role === 'admin') { const e = new Error('Cannot delete admin accounts'); e.status = 400; throw e; }
    const userId = String(user._id || user.id);
    const report = { userId, stopped: {}, cancelledOrders: 0, warnings: [], deleted: {}, uploads: { removed: 0, failed: [] }, auditWritten: false };

    // ── 1) Stop trading first. Any failure aborts deletion with nothing removed. ──
    if (services.stopStrategy) { await services.stopStrategy(userId); report.stopped.strategy = true; }
    if (services.stopDca) {
        const r = await services.stopDca(userId);
        report.stopped.dca = r?.stopped ?? 0;
        report.cancelledOrders += r?.cancelledOrders ?? 0;
        if (r?.failedOrders?.length) throw new Error(`Could not cancel ${r.failedOrders.length} DCA order(s); deletion aborted: ${r.failedOrders.map((f) => f.error || f.orderId).join('; ')}`);
        if (r?.activeDealsLeftOpen?.length) report.warnings.push(`${r.activeDealsLeftOpen.length} DCA deal position(s) were left open on the exchange after cancelling resting orders.`);
    }
    if (services.stopGrids) {
        const r = await services.stopGrids(userId);
        report.stopped.grids = r?.stopped ?? 0;
        report.cancelledOrders += r?.cancelledOrders ?? 0;
        for (const w of r?.warnings || []) report.warnings.push(w);
        if (r?.failed?.length) throw new Error(`Could not stop ${r.failed.length} grid bot(s); deletion aborted: ${r.failed.map((f) => f.error || f.botId).join('; ')}`);
    }
    if (services.stopLegacy) { await services.stopLegacy(userId); report.stopped.legacy = true; }

    // ── 2) Collect upload paths BEFORE deleting the records that reference them. ──
    const uploadPaths = new Set();
    try {
        const journals = models.JournalTrade ? await models.JournalTrade.find({ userId }).select('screenshots').lean() : [];
        for (const t of journals || []) for (const s of t.screenshots || []) { const m = UNLINK_SAFE.exec(String(s.url || '')); if (m) uploadPaths.add(s.url); }
    } catch (e) { report.warnings.push(`Could not list journal uploads: ${e.message}`); }
    try {
        const msgs = models.ChatMessage ? await models.ChatMessage.find({ $or: [{ userId }, { supportUserId: userId }] }).select('images').lean() : [];
        for (const m of msgs || []) for (const img of m.images || []) { const u = UNLINK_SAFE.exec(String(img.url || '')); if (u) uploadPaths.add(img.url); }
    } catch (e) { report.warnings.push(`Could not list chat uploads: ${e.message}`); }

    // ── 3) Purge every user-owned collection, then revoke + delete the User. ──
    for (const [name, Model] of Object.entries(models || {})) {
        if (!Model || name === 'User' || typeof Model.deleteMany !== 'function' || !Model.schema) continue;
        if (Model.schema.path && Model.schema.path('userId')) {
            const r = await Model.deleteMany({ userId });
            report.deleted[name] = Number(r?.deletedCount || 0);
        }
    }
    // Support-thread messages an admin wrote about this user are not matched by userId.
    if (models.ChatMessage && typeof models.ChatMessage.deleteMany === 'function') {
        const extra = await models.ChatMessage.deleteMany({ supportUserId: userId });
        report.deleted.ChatMessage = (report.deleted.ChatMessage || 0) + Number(extra?.deletedCount || 0);
    }
    if (typeof models.User.updateOne === 'function') {
        await models.User.updateOne({ _id: user._id }, { $set: { activeSessionToken: null, activeSessionAt: null } });
    }
    await models.User.findByIdAndDelete(user._id);

    // ── 4) Remove referenced upload files (safe basenames only). ──
    if (typeof services.removeUpload === 'function') {
        for (const url of uploadPaths) {
            const m = UNLINK_SAFE.exec(url);
            if (!m) continue;
            try { await services.removeUpload(m[1], m[2]); report.uploads.removed += 1; }
            catch (e) { if (e && e.code === 'ENOENT') continue; report.uploads.failed.push({ url, error: String(e.message || e) }); }
        }
    }

    // ── 5) Audit entry (never contains secrets). ──
    const entry = {
        action: 'admin_delete_user', targetUserId: userId, at: new Date().toISOString(),
        stopped: report.stopped, cancelledOrders: report.cancelledOrders, deleted: report.deleted,
        uploadsRemoved: report.uploads.removed, warnings: report.warnings,
    };
    if (audit) { try { await audit(entry); report.auditWritten = true; } catch (e) { report.warnings.push(`Audit write failed: ${e.message}`); } }
    return report;
}

module.exports = { deleteUserCascade, UNLINK_SAFE };
