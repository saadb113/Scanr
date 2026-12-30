'use strict';

// SYS-03 / SYS-14 / SYS-29 upload ownership + BOT-06 admin user-deletion cascade tests.
const test = require('node:test');
const assert = require('node:assert/strict');
const uploadsAuth = require('../uploadsAuth');
const { deleteUserCascade } = require('../userDeletion');

function query(value) { return { select: () => ({ lean: async () => value }), lean: async () => value }; }

test('SYS-03: upload paths are normalized strictly (traversal, encoded traversal, unknown kinds rejected)', () => {
    assert.deepEqual(uploadsAuth.normalizeUploadPath('/uploads/journal/a1b2.png'), { kind: 'journal', name: 'a1b2.png', path: '/uploads/journal/a1b2.png' });
    for (const bad of ['/uploads/../server.js', '/uploads/journal/..%2fserver.js', '/uploads/journal/%2e%2e/x', '/uploads/journal/a/b.png', '/uploads/journal/a..b.png', '/etc/passwd', '/uploads/journal/', '/uploads/journal/a b.png', '/uploads/journal/a%00.png']) {
        assert.equal(uploadsAuth.normalizeUploadPath(bad), null, `${bad} must be rejected`);
    }
});

test('SYS-03: journal screenshots are owner-only (admin allowed); other users get not_owner', async () => {
    const journalDocs = [{ userId: 'u1', screenshots: [{ url: '/uploads/journal/shot1.png' }] }];
    const models = { JournalTrade: { findOne: (f) => query(journalDocs.find((d) => d.userId === f.userId && d.screenshots.some((s) => s.url === f['screenshots.url'])) || null) }, ChatMessage: { findOne: () => query(null) } };
    const path = '/uploads/journal/shot1.png';
    assert.equal((await uploadsAuth.authorizeUpload({ urlPath: path, userId: 'u1', models })).allowed, true);
    const other = await uploadsAuth.authorizeUpload({ urlPath: path, userId: 'u2', models });
    assert.equal(other.allowed, false); assert.equal(other.reason, 'not_owner');
    assert.equal((await uploadsAuth.authorizeUpload({ urlPath: path, userId: 'u2', isAdmin: true, models })).allowed, true);
    // Unknown journal file denied even for owner of another file.
    assert.equal((await uploadsAuth.authorizeUpload({ urlPath: '/uploads/journal/shot2.png', userId: 'u1', models })).allowed, false);
});

test('SYS-14/SYS-29: chat images — public channel for signed-in users; support thread only for its owner/admin; deleted denied', async () => {
    const msgs = [
        { channel: 'general', supportUserId: null, userId: 'author1', deletedAt: null, images: [{ url: '/uploads/chat/pub.png' }] },
        { channel: 'support', supportUserId: 'u1', userId: 'u1', deletedAt: null, images: [{ url: '/uploads/chat/priv.png' }] },
        { channel: 'general', supportUserId: null, userId: 'author1', deletedAt: new Date(), images: [{ url: '/uploads/chat/deleted.png' }] },
    ];
    const models = { ChatMessage: { findOne: (f) => query(msgs.find((m) => m.deletedAt == null && m.images.some((i) => i.url === f['images.url'])) || null) }, JournalTrade: { findOne: () => query(null) } };
    // Public image readable by any signed-in user.
    assert.equal((await uploadsAuth.authorizeUpload({ urlPath: '/uploads/chat/pub.png', userId: 'someone-else', models })).allowed, true);
    // Private support image: only the thread owner or an admin.
    assert.equal((await uploadsAuth.authorizeUpload({ urlPath: '/uploads/chat/priv.png', userId: 'u1', models })).allowed, true);
    const intruder = await uploadsAuth.authorizeUpload({ urlPath: '/uploads/chat/priv.png', userId: 'u2', models });
    assert.equal(intruder.allowed, false); assert.equal(intruder.reason, 'not_thread_member');
    assert.equal((await uploadsAuth.authorizeUpload({ urlPath: '/uploads/chat/priv.png', userId: 'admin1', isAdmin: true, models })).allowed, true);
    // Deleted messages' images are no longer served.
    assert.equal((await uploadsAuth.authorizeUpload({ urlPath: '/uploads/chat/deleted.png', userId: 'author1', models })).allowed, false);
    // Payment screenshots and unknown kinds are never served to non-admins.
    for (const p of ['/uploads/payments/proof.png', '/uploads/other/x.png']) {
        const r = await uploadsAuth.authorizeUpload({ urlPath: p, userId: 'u1', models });
        assert.equal(r.allowed, false);
        assert.equal((await uploadsAuth.authorizeUpload({ urlPath: p, userId: 'admin1', isAdmin: true, models })).allowed, true);
    }
});

function makeDeletionWorld() {
    const events = [];
    const deleted = {};
    class FakeModel {
        constructor(name, hasUserId = true) { this.name = name; this.schema = { path: (p) => (hasUserId && p === 'userId' ? {} : null) }; }
        async deleteMany(filter) {
            events.push(`delete:${this.name}:${JSON.stringify(filter)}`);
            const n = this.name === 'ChatMessage' && filter.supportUserId ? 2 : 3;
            return { deletedCount: n };
        }
        find(filter) {
            events.push(`find:${this.name}`);
            if (this.name === 'JournalTrade') return query([{ screenshots: [{ url: '/uploads/journal/shot1.png' }, { url: '/uploads/payments/proof.png' }] }]);
            if (this.name === 'ChatMessage') return query([{ images: [{ url: '/uploads/chat/chatshot.png' }] }]);
            return query([]);
        }
    }
    const models = {
        User: {
            schema: { path: () => null },
            updateOne: async () => { events.push('revoke-session'); return { modifiedCount: 1 }; },
            findByIdAndDelete: async () => { events.push('delete:User'); return { ok: true }; },
        },
        Strategy: new FakeModel('Strategy'),
        DcaBot: new FakeModel('DcaBot'),
        DcaDeal: new FakeModel('DcaDeal'),
        GridBot: new FakeModel('GridBot'),
        JournalTrade: new FakeModel('JournalTrade'),
        ChatMessage: new FakeModel('ChatMessage'),
        ChatRead: new FakeModel('ChatRead'),
        LoginOnlyModel: new FakeModel('LoginOnlyModel', false),
    };
    const services = {
        stopStrategy: async () => { events.push('stop:strategy'); },
        stopDca: async () => { events.push('stop:dca'); return { stopped: 2, cancelledOrders: 4, failedOrders: [], activeDealsLeftOpen: [{ botId: 'd1' }] }; },
        stopGrids: async () => { events.push('stop:grids'); return { stopped: 1, cancelledOrders: 2, warnings: ['inventory left'], failed: [] }; },
        stopLegacy: async () => { events.push('stop:legacy'); },
        removeUpload: async (kind, name) => { events.push(`unlink:${kind}/${name}`); if (name === 'chatshot.png') { const e = new Error('locked'); e.code = 'EBUSY'; throw e; } },
    };
    const audits = [];
    const audit = async (entry) => { events.push('audit'); audits.push(entry); };
    return { events, deleted, models, services, audits, audit };
}

test('BOT-06: deletion stops every bot and cancels orders BEFORE removing any data; purges user-owned collections, revokes session, deletes files and audits', async () => {
    const w = makeDeletionWorld();
    const report = await deleteUserCascade({ user: { _id: 'u1', role: 'user' }, models: w.models, services: w.services, audit: w.audit });
    const idx = (prefix) => w.events.findIndex((e) => e.startsWith(prefix));
    // All trading stops happen before the first deleteMany.
    for (const stop of ['stop:strategy', 'stop:dca', 'stop:grids', 'stop:legacy']) {
        assert.ok(idx(stop) >= 0, `${stop} called`);
        assert.ok(idx(stop) < idx('delete:'), `${stop} must precede data deletion`);
    }
    // Revoke/delete user comes after collection purge; audit last.
    assert.ok(idx('delete:Strategy') < idx('revoke-session'));
    assert.ok(idx('revoke-session') < idx('delete:User'));
    assert.ok(idx('delete:User') < idx('audit'));
    // Every model with userId is purged; models without userId are not.
    for (const name of ['Strategy', 'DcaBot', 'DcaDeal', 'GridBot', 'JournalTrade', 'ChatMessage', 'ChatRead']) {
        assert.ok(w.events.some((e) => e.startsWith(`delete:${name}:`)), `${name} purged`);
        assert.equal(report.deleted[name] >= 3, true);
    }
    assert.ok(!w.events.some((e) => e.startsWith('delete:LoginOnlyModel')));
    // Support-thread replies are also purged via supportUserId.
    assert.ok(w.events.some((e) => e.startsWith('delete:ChatMessage:') && e.includes('supportUserId')));
    // Only safe journal/chat uploads are removed; payment proof path is never touched.
    assert.ok(w.events.includes('unlink:journal/shot1.png'));
    assert.ok(w.events.includes('unlink:chat/chatshot.png'));
    assert.ok(!w.events.some((e) => e.includes('payments')));
    assert.equal(report.uploads.removed, 1);
    assert.equal(report.uploads.failed.length, 1, 'failed unlink is reported, not hidden');
    assert.equal(report.cancelledOrders, 6);
    assert.ok(report.warnings.some((x) => /DCA deal position/.test(x)));
    assert.ok(report.warnings.some((x) => /inventory left/.test(x)));
    assert.equal(w.audits.length, 1);
    assert.equal(w.audits[0].action, 'admin_delete_user');
    assert.equal(w.audits[0].targetUserId, 'u1');
    assert.equal(report.auditWritten, true);
});

test('BOT-06: a failed bot stop/cancel ABORTS deletion before any record is deleted', async () => {
    const w = makeDeletionWorld();
    w.services.stopGrids = async () => { w.events.push('stop:grids-failed'); return { stopped: 0, cancelledOrders: 0, warnings: [], failed: [{ botId: 'g1', error: 'venue unavailable' }] }; };
    await assert.rejects(() => deleteUserCascade({ user: { _id: 'u1', role: 'user' }, models: w.models, services: w.services, audit: w.audit }), /deletion aborted.*venue unavailable/);
    assert.ok(!w.events.some((e) => e.startsWith('delete:') || e.startsWith('unlink:')), 'nothing deleted when a bot cannot be stopped');
    const w2 = makeDeletionWorld();
    w2.services.stopDca = async () => { w2.events.push('stop:dca-failed'); return { stopped: 1, cancelledOrders: 0, failedOrders: [{ botId: 'b1', orderId: 'o1', error: 'cancel rejected' }], activeDealsLeftOpen: [] }; };
    await assert.rejects(() => deleteUserCascade({ user: { _id: 'u1', role: 'user' }, models: w2.models, services: w2.services, audit: w2.audit }), /deletion aborted.*cancel rejected/);
    assert.ok(!w2.events.some((e) => e.startsWith('delete:') || e.startsWith('unlink:')));
});

test('BOT-06: admin accounts cannot be deleted; missing user reports NOT_FOUND', async () => {
    const w = makeDeletionWorld();
    await assert.rejects(() => deleteUserCascade({ user: { _id: 'a1', role: 'admin' }, models: w.models, services: w.services }), (e) => e.status === 400);
    await assert.rejects(() => deleteUserCascade({ user: null, models: w.models, services: w.services }), (e) => e.code === 'NOT_FOUND');
    assert.equal(w.events.length, 0);
});
