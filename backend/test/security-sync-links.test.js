'use strict';

// SYS-17 upstream sync sanity guards + SYS-15/SYS-30 announcement confirmation & link safety.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { sanitizeLink } = require('../notifications');

test('SYS-30: notification/announcement links are internal-only — javascript:, external, protocol-relative and backslash tricks are stripped', () => {
    assert.equal(sanitizeLink('/pricing'), '/pricing');
    assert.equal(sanitizeLink('/journal?trade=1#top'), '/journal?trade=1#top');
    assert.equal(sanitizeLink('  /terminal?symbol=BTCUSDT  '), '/terminal?symbol=BTCUSDT');
    for (const bad of ['javascript:alert(1)', 'JAVASCRIPT:alert(1)', 'data:text/html,<script>alert(1)</script>', 'https://evil.example', 'http://evil.example', '//evil.example', '///evil.example', '/\\evil.example', '/\tevil', '/ok\nLocation: https://evil', '', null, undefined]) {
        assert.equal(sanitizeLink(bad), '', `${String(bad)} must be rejected`);
    }
    assert.ok(sanitizeLink('/' + 'a'.repeat(1000)).length <= 400, 'links are length-capped');
});

test('SYS-17: macro calendar sync refuses sharply smaller/partial feeds before any upsert or delete', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'macroSync.js'), 'utf8');
    const guard = src.indexOf('Calendar sync aborted');
    const bulk = src.indexOf('EconomicEvent.bulkWrite');
    const del = src.indexOf("EconomicEvent.deleteMany({ source: 'tradingview'");
    assert.ok(guard > 0, 'macro sync has an abort guard');
    assert.ok(guard < bulk && guard < del, 'guard runs before any write/delete');
    assert.match(src.slice(guard - 400, guard), /existingCount >= 50 && docs\.length < Math\.floor\(existingCount \* 0\.5\)/, 'threshold check present');
    assert.ok(/if \(!docs\.length\) throw new Error/.test(src), 'empty feed still throws before deleting');
});

test('SYS-17: news sync aborts on zero healthy feeds/items before deleting; retention only runs on healthy syncs', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'newsSync.js'), 'utf8');
    const guard = src.indexOf('if (!feedsOk || !writes.length)');
    const bulk = src.indexOf('NewsItem.bulkWrite(writes');
    const retention = src.indexOf('NewsItem.deleteMany({ published_at');
    const legacy = src.indexOf("NewsItem.deleteMany({ external_id: /^cp:/ })");
    assert.ok(guard > 0 && guard < bulk && guard < retention && guard < legacy, 'abort guard precedes every delete/bulk operation');
    assert.match(src.slice(guard, guard + 240), /throw new Error\(`News sync aborted/);
    assert.ok(/if \(writes\.length >= 5\) \{[\s\S]*?NewsItem\.deleteMany\(\{ published_at/.test(src), 'retention/pruning only on a healthy sync');
    assert.ok(retention < legacy, 'legacy row cleanup happens after healthy bulk write');
});

test('SYS-17: unlock sync skips per-protocol pruning when a fresh payload is sharply smaller than existing rows', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'unlockSync.js'), 'utf8');
    const count = src.indexOf('TokenUnlock.countDocuments');
    const prune = src.indexOf('await TokenUnlock.deleteMany({', src.indexOf('TokenUnlock.countDocuments'));
    assert.ok(count > 0 && prune > count, 'existing stale rows are counted before pruning');
    assert.ok(/if \(existing < 10 \|\| docs\.length >= Math\.floor\(existing \* 0\.5\)\)/.test(src), 'prune only when payload is plausibly complete');
    assert.ok(/if \(docs\.length\) \{/.test(src), 'empty parse result never reaches deleteMany');
});

test('SYS-15: announcements require explicit confirmation (recipient preview first) and every send is audit-logged', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'notification_routes.js'), 'utf8');
    const route = src.slice(src.indexOf("adminRouter.post('/announcements'"), src.indexOf("adminRouter.delete('/announcements/:id'"));
    assert.match(route, /if \(confirm !== true\)/);
    assert.match(route, /needsConfirmation: true, recipients: recipients\.length/);
    assert.match(route, /status\(409\)/);
    const sendIdx = route.indexOf('notifications.sendAnnouncement');
    const confirmIdx = route.indexOf('if (confirm !== true)');
    assert.ok(confirmIdx > 0 && sendIdx > confirmIdx, 'sendAnnouncement is only reached after the confirmation gate');
    assert.match(route, /action: 'admin_announcement_sent'/);
    assert.match(route, /AppSettings\.create/);
    assert.match(route, /recipients: result\.recipients/);
    const ui = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'src', 'pages', 'admin', 'AdminAnnouncements.jsx'), 'utf8');
    assert.match(ui, /needsConfirmation/);
    assert.match(ui, /await confirm\(\{ title: 'Send this announcement\?'/);
    assert.ok(!ui.includes('window.confirm'), 'styled website confirm, never native popup');
    assert.match(ui, /confirm: true/);
});
