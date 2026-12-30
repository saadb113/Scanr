'use strict';

// SYS-18 notifier defects: server-verified order summaries, Discord test rate limiting,
// and a single admin-global Telegram bot token.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { OrderReceipt } = require('../models');
const receipts = require('../utils/orderReceipts');

function installFakeReceipts() {
    const origUpdate = OrderReceipt.findOneAndUpdate; const origFindOne = OrderReceipt.findOne;
    const rows = [];
    OrderReceipt.findOneAndUpdate = async (filter, update) => {
        let row = rows.find((r) => r.userId === filter.userId && r.orderId === filter.orderId);
        if (!row) { row = { ...filter, ...update.$set }; rows.push(row); } else Object.assign(row, update.$set);
        return row;
    };
    OrderReceipt.findOne = (filter) => ({ lean: async () => rows.find((r) => r.userId === filter.userId && r.orderId === filter.orderId && (!filter.expiresAt || r.expiresAt > new Date())) || null });
    return { rows, restore() { OrderReceipt.findOneAndUpdate = origUpdate; OrderReceipt.findOne = origFindOne; } };
}

test('SYS-18: order receipts are server-created, per-user, sanitized, expiring, and the summary ignores any client-supplied fields', async () => {
    const fake = installFakeReceipts();
    try {
        assert.equal(await receipts.recordOrderReceipt('', { orderId: '1', symbol: 'BTCUSDT' }), null, 'user required');
        assert.equal(await receipts.recordOrderReceipt('u1', { orderId: '', symbol: 'BTCUSDT' }), null, 'orderId required');
        const rec = await receipts.recordOrderReceipt('u1', {
            orderId: '9001', symbol: ' btcusdt ', side: 'Buy', orderType: 'Market', qty: '0.01', price: '100', sl: '95', tp: '110', leverage: '5', market: 'futures',
            // hostile extra fields are not stored
            userId: 'attacker', html: '<script>', profit: 999999,
        });
        assert.equal(rec.userId, 'u1'); assert.equal(rec.symbol, 'BTCUSDT'); assert.equal(rec.qty, 0.01); assert.equal(rec.leverage, 5);
        assert.equal(rec.userId, 'u1', 'userId cannot be overridden by payload');
        assert.ok(rec.expiresAt instanceof Date && rec.expiresAt.getTime() > Date.now());
        // Lookup is scoped to the owning user and not expired.
        assert.ok(await receipts.getOrderReceipt('u1', '9001'));
        assert.equal(await receipts.getOrderReceipt('u2', '9001'), null, 'another user cannot use the receipt');
        assert.equal(await receipts.getOrderReceipt('u1', 'does-not-exist'), null);
        // Expired receipt is not returned.
        fake.rows[0].expiresAt = new Date(Date.now() - 1000);
        assert.equal(await receipts.getOrderReceipt('u1', '9001'), null);
        fake.rows[0].expiresAt = new Date(Date.now() + 60000);
        // Summary comes only from the stored receipt — a forged client body has no effect.
        const summary = receipts.receiptToOrderSummary(await receipts.getOrderReceipt('u1', '9001'));
        assert.deepEqual(
            { orderId: summary.orderId, symbol: summary.symbol, side: summary.side, qty: summary.qty, price: summary.price, sl: summary.sl, tp: summary.tp },
            { orderId: '9001', symbol: 'BTCUSDT', side: 'Buy', qty: 0.01, price: 100, sl: 95, tp: 110 },
        );
        assert.equal(receipts.receiptToOrderSummary(null), null);
    } finally { fake.restore(); }
});

test('SYS-18: notify/order reads only the server receipt; order routes write receipts; frontend sends only orderId', () => {
    const root = path.join(__dirname, '..', '..');
    const server = fs.readFileSync(path.join(root, 'backend', 'server.js'), 'utf8');
    const notify = server.slice(server.indexOf("app.post('/api/discord/notify/order'"), server.indexOf('//  PRICE ALERTS'));
    assert.match(notify, /const orderId = String\(req\.body\?\.orderId \|\| ''\)\.trim\(\)/);
    assert.match(notify, /orderReceipts\.getOrderReceipt\(req\.appUserId, orderId\)/);
    assert.match(notify, /if \(!receipt\) return res\.status\(404\)/);
    assert.match(notify, /const summary = orderReceipts\.receiptToOrderSummary\(receipt\)/);
    assert.match(notify, /orderSummaryEmbed\(summary\)/);
    assert.match(notify, /orderSummaryText\(summary\)/);
    assert.ok(!/orderSummaryEmbed\(req\.body\)|orderSummaryText\(req\.body\)|orderSummaryText\(doc\./.test(notify), 'client body / legacy token never used');
    // Binance + demo order routes record receipts.
    const binanceOrder = server.slice(server.indexOf("app.post('/api/binance/terminal/order'"), server.indexOf("app.post('/api/binance/terminal/close'"));
    assert.match(binanceOrder, /orderReceipts\.recordOrderReceipt\(req\.appUserId, \{[\s\S]*?orderId: entry\.orderId/);
    const demoRoutes = fs.readFileSync(path.join(root, 'backend', 'demo_routes.js'), 'utf8');
    const demoOrder = demoRoutes.slice(demoRoutes.indexOf("router.post('/demo/terminal/order'"), demoRoutes.indexOf("router.post('/demo/terminal/close'"));
    assert.match(demoOrder, /recordOrderReceipt\(uid, \{[\s\S]*?orderId: result\?\.orderId/);
    // Frontend posts only the orderId.
    const orderForm = fs.readFileSync(path.join(root, 'frontend', 'src', 'components', 'trading', 'OrderForm.jsx'), 'utf8');
    assert.match(orderForm, /api\.post\('\/api\/discord\/notify\/order', \{ orderId: String\(result\.orderId \|\| ''\) \}\)/);
    assert.ok(!/notify\/order', \{[^}]*qty: finalQty/.test(orderForm), 'client no longer supplies order fields to the notifier');
});

test('SYS-18: Discord test endpoint is rate-limited per user+webhook; Telegram bot token is admin-global only (no legacy per-user reads)', () => {
    const root = path.join(__dirname, '..', '..', 'backend');
    const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
    assert.match(server, /const discordTestRateLimit = createRateLimiter\(\{ windowMs: 60 \* 1000, max: 5/);
    assert.match(server, /const discordTestRateLimit = createRateLimiter[\s\S]{0,500}?webhookUrl[\s\S]{0,300}?req\.session\?\.userId \|\| req\.appUserId \|\| 'anon'/);
    assert.match(server, /app\.post\('\/api\/discord\/test', requireActiveAuth, discordTestRateLimit/);
    // Per-user telegram.botToken is ignored on save and never read for sending.
    assert.match(server, /delete tg\.botToken;/);
    assert.match(server, /sendTelegramMessage\(tgBot\.getBotToken\(\), doc\.telegram\.chatId, orderSummaryText\(summary\)\)/);
    assert.match(server, /sendTelegramMessage\(tgBot\.getBotToken\(\), settings\.telegram\.chatId, priceAlertText/);
    assert.ok(!/doc\.telegram\.botToken|settings\.telegram\.botToken/.test(server.replace(/secretBox\.open\(t\.botToken\)/g, '')), 'no legacy per-user botToken read in server order/price alerts');
    const notifier = fs.readFileSync(path.join(root, 'telegramNotifier.js'), 'utf8');
    assert.ok(!/settingsDoc\?\.telegram\?\.botToken/.test(notifier), 'telegramNotifier must not read legacy per-user token');
    const tv = fs.readFileSync(path.join(root, 'tradingViewWebhook.js'), 'utf8');
    assert.ok(!/sendTelegramMessage\(telegram\.botToken/.test(tv));
    const cal = fs.readFileSync(path.join(root, 'calendar_routes.js'), 'utf8');
    assert.ok(!/settings\.telegram\?\.botToken|settings\.telegram\.botToken/.test(cal));
});
