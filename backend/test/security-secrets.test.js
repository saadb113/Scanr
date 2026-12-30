'use strict';

// SYS-01 encrypted-at-rest/masked secrets + SYS-02 signed one-time Telegram link tokens.
process.env.CREDENTIALS_KEY = 'scanr-audit-test-credentials-key';
const test = require('node:test');
const assert = require('node:assert/strict');
const secretBox = require('../utils/secretBox');
const { createTelegramLinkToken, verifyTelegramLinkToken } = require('../utils/telegramLink');
const tgBot = require('../telegramBot');
const { TelegramLinkToken, User, Settings } = require('../models');

test('SYS-01 secretBox: seals at rest, opens/masks on read, and masked or blank saves never overwrite the secret', () => {
    assert.equal(secretBox.open(''), '');
    const sealed = secretBox.seal('sk-live-super-secret-1234');
    assert.ok(sealed.startsWith('v1.'), 'stored value must be ciphertext');
    assert.ok(!sealed.includes('super-secret'), 'ciphertext must not contain the plaintext');
    assert.equal(secretBox.open(sealed), 'sk-live-super-secret-1234');
    assert.equal(secretBox.mask(sealed), '••••••••1234');
    assert.ok(!secretBox.mask(sealed).includes('super-secret'));
    // Double-sealing an already sealed value is a no-op.
    assert.equal(secretBox.seal(sealed), sealed);

    // Write semantics: undefined / '' / masked → keep existing (and encrypt legacy plaintext).
    assert.equal(secretBox.open(secretBox.sealFieldUpdate(undefined, sealed)), 'sk-live-super-secret-1234');
    assert.equal(secretBox.open(secretBox.sealFieldUpdate('', sealed)), 'sk-live-super-secret-1234');
    assert.equal(secretBox.open(secretBox.sealFieldUpdate('••••••••1234', sealed)), 'sk-live-super-secret-1234');
    const upgraded = secretBox.sealFieldUpdate('', 'legacy-plaintext-key');
    assert.ok(upgraded.startsWith('v1.'), 'legacy plaintext is encrypted on next write');
    assert.equal(secretBox.open(upgraded), 'legacy-plaintext-key');
    // Explicit clear removes; a new value replaces and is encrypted.
    assert.equal(secretBox.sealFieldUpdate(null, sealed), '');
    const replaced = secretBox.sealFieldUpdate('new-key-5678', sealed);
    assert.ok(replaced.startsWith('v1.') && replaced !== sealed);
    assert.equal(secretBox.open(replaced), 'new-key-5678');
});

test('SYS-01: publicSettings masks Discord webhook, AI keys and Telegram token and only exposes has* flags', () => {
    const doc = {
        userId: 'u1',
        discord: { webhookUrl: secretBox.seal('https://discord.com/api/webhooks/111/aaa-secret-token'), alerts: { priceAlert: true } },
        ai: { provider: 'glm', glmApiKey: secretBox.seal('glm-secret-key-9999'), kimiApiKey: secretBox.seal('kimi-secret-key-8888'), claudeApiKey: '' },
        telegram: { chatId: '123', botToken: secretBox.seal('123456:telegram-secret-token'), alerts: {} },
    };
    const out = secretBox.publicSettings(doc);
    const flat = JSON.stringify(out);
    for (const secret of ['aaa-secret-token', 'glm-secret-key-9999', 'kimi-secret-key-8888', 'telegram-secret-token']) {
        assert.ok(!flat.includes(secret), `raw secret leaked: ${secret}`);
    }
    assert.equal(out.discord.hasWebhook, true);
    assert.equal(out.discord.webhookUrl, '••••••••oken'); // last 4 chars only
    assert.equal(out.ai.hasGlmApiKey, true); assert.equal(out.ai.hasKimiApiKey, true); assert.equal(out.ai.hasClaudeApiKey, false);
    assert.equal(out.ai.glmApiKey, '••••••••9999');
    assert.equal(out.telegram.hasBotToken, true);
    assert.equal(out.telegram.chatId, '123');
    // Non-secret fields survive untouched.
    assert.deepEqual(out.discord.alerts, { priceAlert: true });
});

test('SYS-02 telegram link tokens: compact URL-safe, signed, expiring, not containing the raw user id', () => {
    const uid = '64b7f0a1c2d3e4f5a6b7c8d9';
    const now = 1790000000000;
    const { token, nonce, expiresAt } = createTelegramLinkToken(uid, { ttlMs: 600000, now });
    assert.ok(token.length <= 64, `token must fit Telegram's 64-char start parameter (got ${token.length})`);
    assert.match(token, /^[A-Za-z0-9_-]+$/);
    assert.ok(!token.toLowerCase().includes(uid), 'token must not contain the user id');
    const v = verifyTelegramLinkToken(token, { now: now + 1000 });
    assert.equal(v.ok, true); assert.equal(v.userId, uid); assert.equal(v.nonce, nonce);
    assert.equal(expiresAt, now + 600000);
    // Expired
    assert.equal(verifyTelegramLinkToken(token, { now: now + 600001 }).reason, 'expired');
    // Tampered signature / payload
    const badSig = token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A');
    assert.equal(verifyTelegramLinkToken(badSig, { now }).ok, false);
    const flipped = verifyTelegramLinkToken('tg1' + 'A'.repeat(35) + token.slice(38), { now });
    assert.equal(flipped.ok, false);
    // Old unsigned user_<id> start parameter is not a valid token.
    assert.equal(verifyTelegramLinkToken(`user_${uid}`, { now }).ok, false);
    assert.equal(verifyTelegramLinkToken('', { now }).ok, false);
});

function installTelegramFakes() {
    const orig = {
        consume: TelegramLinkToken.findOneAndUpdate, exists: User.exists,
        sFind: Settings.findOne, sFindUpd: Settings.findOneAndUpdate,
    };
    const state = { tokens: new Map(), chatId: '', updates: [], messages: [] };
    TelegramLinkToken.findOneAndUpdate = async (filter, update) => {
        const row = state.tokens.get(filter.jti);
        if (!row || row.userId !== filter.userId || row.usedAt != null || !(row.expiresAt.getTime() > Date.now())) return null;
        row.usedAt = new Date(); return row;
    };
    User.exists = async ({ _id }) => ({ _id });
    Settings.findOne = () => ({ select: () => ({ lean: async () => ({ telegram: { chatId: state.chatId } }) }) });
    Settings.findOneAndUpdate = async (_f, u) => { state.chatId = u.$set['telegram.chatId']; state.updates.push(u.$set); return {}; };
    const originalFetch = global.fetch;
    global.fetch = async (url, options) => {
        state.messages.push(JSON.parse(options.body));
        return { ok: true, json: async () => ({ ok: true }), text: async () => '{"ok":true}' };
    };
    return {
        state,
        restore() {
            TelegramLinkToken.findOneAndUpdate = orig.consume; User.exists = orig.exists;
            Settings.findOne = orig.sFind; Settings.findOneAndUpdate = orig.sFindUpd;
            global.fetch = originalFetch;
        },
    };
}

test('SYS-02: /start with a valid signed token links once; replays and the old user_<id> form are ignored', async () => {
    const fake = installTelegramFakes();
    const uid = '64b7f0a1c2d3e4f5a6b7c8d9';
    try {
        const { token, nonce, expiresAt } = createTelegramLinkToken(uid, { ttlMs: 600000 });
        fake.state.tokens.set(nonce, { userId: uid, usedAt: null, expiresAt: new Date(expiresAt) });
        const upd = (text, chatId = 555) => ({ message: { text, chat: { id: chatId } } });

        // Old unsigned link does nothing.
        await tgBot.handleUpdate('bot-token', upd(`/start user_${uid}`));
        assert.equal(fake.state.updates.length, 0, 'unsigned /start must not link');

        // Valid signed token links the chat exactly once.
        await tgBot.handleUpdate('bot-token', upd(`/start ${token}`));
        assert.equal(fake.state.chatId, '555');
        assert.equal(fake.state.updates.length, 1);
        assert.equal(fake.state.messages.length, 1);
        assert.match(fake.state.messages[0].text, /connected successfully/i);

        // Replaying the same token from another chat is ignored (single-use).
        await tgBot.handleUpdate('bot-token', upd(`/start ${token}`, 777));
        assert.equal(fake.state.chatId, '555');
        assert.equal(fake.state.updates.length, 1);
        assert.equal(fake.state.messages.length, 1);

        // Expired token is ignored.
        const exp = createTelegramLinkToken(uid, { ttlMs: 1000, now: Date.now() - 60000 });
        fake.state.tokens.set(exp.nonce, { userId: uid, usedAt: null, expiresAt: new Date(Date.now() - 1000) });
        await tgBot.handleUpdate('bot-token', upd(`/start ${exp.token}`, 888));
        assert.equal(fake.state.chatId, '555');

        // Relinking from a new chat works with a fresh token and notifies the previous chat.
        const fresh = createTelegramLinkToken(uid, { ttlMs: 600000 });
        fake.state.tokens.set(fresh.nonce, { userId: uid, usedAt: null, expiresAt: new Date(fresh.expiresAt) });
        await tgBot.handleUpdate('bot-token', upd(`/start ${fresh.token}`, 999));
        assert.equal(fake.state.chatId, '999');
        assert.ok(fake.state.messages.some((m) => String(m.chat_id) === '555' && /moved to a different Telegram chat/i.test(m.text)), 'previous chat must be notified of relink');
        assert.ok(fake.state.messages.some((m) => String(m.chat_id) === '999' && /connected successfully/i.test(m.text)));
    } finally { fake.restore(); }
});
