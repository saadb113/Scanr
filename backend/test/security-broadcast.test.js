'use strict';

// SYS-15: confirmed announcement broadcasts are rate-limited per admin, every send is
// audit-logged (awaited), preview requests never consume quota, audit failure is reported.
const test = require('node:test');
const assert = require('node:assert/strict');
const notifications = require('../notifications');
const { AppSettings } = require('../models');
const { adminRouter } = require('../notification_routes');

const routeLayer = adminRouter.stack.find((l) => l.route && l.route.path === '/announcements' && l.route.methods.post);
const handlers = routeLayer.route.stack.map((s) => s.handle);

function makeRes() {
    const out = { statusCode: 200, body: null };
    const res = {
        headers: {},
        setHeader(k, v) { res.headers[String(k).toLowerCase()] = v; return res; },
        status(code) { out.statusCode = code; return res; },
        json(body) { out.body = body; return res; },
    };
    return { res, out };
}
async function invoke(req) {
    const { res, out } = makeRes();
    let i = 0;
    const next = (err) => {
        if (err) throw err;
        const h = handlers[i++];
        if (!h) return undefined;
        return h(req, res, next);
    };
    await next();
    return out;
}
const adminId = () => `admin-broadcast-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

test('SYS-15: preview (no confirm) returns recipient count without sending, never consumes quota, and confirmed sends are capped per admin', async () => {
    const origSend = notifications.sendAnnouncement; const origRecipients = notifications.announcementRecipients; const origCreate = AppSettings.create;
    let sends = 0; const audits = [];
    notifications.sendAnnouncement = async (args) => { sends += 1; return { recipients: 7, announcementId: 'a1', sentBy: args.sentBy }; };
    notifications.announcementRecipients = async () => ({ recipients: ['u1', 'u2', 'u3'] });
    AppSettings.create = async (doc) => { audits.push(doc); return doc; };
    const uid = adminId();
    try {
        // Preview: 409 with needsConfirmation + count; nothing sent/audited.
        let out = await invoke({ session: { userId: uid }, body: { title: 'Hello', body: 'Message', link: '/pricing' } });
        assert.equal(out.statusCode, 409);
        assert.equal(out.body.needsConfirmation, true);
        assert.equal(out.body.recipients, 3);
        assert.match(out.body.error, /Confirm to send/);
        assert.equal(sends, 0); assert.equal(audits.length, 0);

        // 5 confirmed sends succeed; each writes an awaited audit entry with actor + recipient count.
        for (let i = 1; i <= 5; i += 1) {
            out = await invoke({ session: { userId: uid }, body: { title: 'Hello', body: 'Message', link: '/pricing', confirm: true } });
            assert.equal(out.statusCode, 200, `send ${i} should succeed`);
            assert.equal(out.body.ok, true); assert.equal(out.body.auditLogged, true); assert.equal(out.body.recipients, 7);
            assert.equal(audits.length, i);
            const entry = JSON.parse(audits[i - 1].value);
            assert.equal(entry.action, 'admin_announcement_sent'); assert.equal(entry.actorId, uid); assert.equal(entry.recipients, 7); assert.equal(entry.title, 'Hello');
            assert.match(audits[i - 1].key, /^admin_audit_announcement_/);
            assert.ok(!audits[i - 1].value.includes('Message'), 'audit never stores the message body');
        }
        // 6th confirmed send within 10 minutes → 429, nothing sent/audited.
        out = await invoke({ session: { userId: uid }, body: { title: 'Spam', body: 'Message', confirm: true } });
        assert.equal(out.statusCode, 429);
        assert.match(out.body.error, /Too many announcement broadcasts/);
        assert.equal(sends, 5); assert.equal(audits.length, 5);

        // Preview still works after quota exhaustion (only confirmed sends count).
        out = await invoke({ session: { userId: uid }, body: { title: 'Preview', body: 'x' } });
        assert.equal(out.statusCode, 409);
        assert.equal(out.body.needsConfirmation, true);

        // Another admin has an independent quota.
        out = await invoke({ session: { userId: adminId() }, body: { title: 'Other admin', body: 'Message', confirm: true } });
        assert.equal(out.statusCode, 200);
        assert.equal(sends, 6);
    } finally { notifications.sendAnnouncement = origSend; notifications.announcementRecipients = origRecipients; AppSettings.create = origCreate; }
});

test('SYS-15: an audit write failure is logged and reported honestly (send already happened, auditLogged:false)', async () => {
    const origSend = notifications.sendAnnouncement; const origCreate = AppSettings.create; const origErr = console.error;
    let sends = 0;
    notifications.sendAnnouncement = async () => { sends += 1; return { recipients: 1 }; };
    AppSettings.create = async () => { throw new Error('mongo audit down'); };
    const logged = []; console.error = (...a) => logged.push(a.join(' '));
    try {
        const out = await invoke({ session: { userId: adminId() }, body: { title: 'Hello', body: 'Message', confirm: true } });
        assert.equal(out.statusCode, 200);
        assert.equal(out.body.ok, true);
        assert.equal(out.body.auditLogged, false);
        assert.equal(sends, 1);
        assert.ok(logged.some((l) => /audit write failed/.test(l)));
    } finally { notifications.sendAnnouncement = origSend; AppSettings.create = origCreate; console.error = origErr; }
});
