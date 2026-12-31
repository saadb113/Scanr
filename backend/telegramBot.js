const { Settings, AppSettings, User, TelegramLinkToken } = require('./models');
const { verifyTelegramLinkToken } = require('./utils/telegramLink');
// Basic per-chat rate limit for link attempts (forged/expired tokens cannot be spammed).
const linkAttempts = new Map();
function linkRateLimited(chatId) {
    const key = String(chatId); const now = Date.now();
    const row = linkAttempts.get(key) || { at: now, n: 0 };
    if (now - row.at > 10 * 60 * 1000) { row.at = now; row.n = 0; }
    row.n += 1; linkAttempts.set(key, row);
    if (linkAttempts.size > 5000) { for (const [k, v] of linkAttempts) if (now - v.at > 10 * 60 * 1000) linkAttempts.delete(k); }
    return row.n > 10;
}

// Telegram Bot API base. Override with TELEGRAM_API_BASE for local mock tests;
// defaults to the real Bot API.
function tgBase() {
    return String(process.env.TELEGRAM_API_BASE || 'https://api.telegram.org').replace(/\/+$/, '');
}

let isPolling = false;
let pollingTimer = null;
let currentToken = null;
let botUsername = null;
let generation = 0;

async function fetchBotMe(token) {
    try {
        const r = await fetch(`${tgBase()}/bot${token}/getMe`, { signal: AbortSignal.timeout(10000) });
        const j = await r.json();
        if (j.ok) return j.result.username || '';
    } catch (e) { /* network error */ }
    return null;
}

async function handleUpdate(token, update) {
    const msg = update && update.message;
    if (!msg || typeof msg.text !== 'string' || !msg.chat) return;
    const text = msg.text.trim();
    const chatId = msg.chat.id;
    // Deep link from the app: https://t.me/<bot>?start=<signed one-time token>.
    // The old unsigned "user_<id>" form is no longer accepted [SYS-02].
    const m = text.match(/^\/start(?:@\w+)?\s+([A-Za-z0-9_-]{20,64})$/);
    if (!m) return;
    if (linkRateLimited(chatId)) return;
    const verified = verifyTelegramLinkToken(m[1]);
    if (!verified.ok) {
        console.warn(`[Telegram] Rejected link token (${verified.reason}) from chat ${chatId}`);
        return;
    }
    const { userId, nonce } = verified;
    try {
        const exists = await User.exists({ _id: userId });
        if (!exists) {
            console.warn('[Telegram] /start for unknown user ignored');
            return;
        }
        // Single-use: atomically consume the nonce; replays find usedAt already set.
        const consumed = await TelegramLinkToken.findOneAndUpdate(
            { jti: nonce, userId, usedAt: null, expiresAt: { $gt: new Date() } },
            { $set: { usedAt: new Date() } },
            { new: true }
        );
        if (!consumed) {
            console.warn(`[Telegram] Link token already used or unknown (chat ${chatId}) ignored`);
            return;
        }
        const previous = await Settings.findOne({ userId }).select('telegram.chatId').lean();
        const prevChat = previous?.telegram?.chatId ? String(previous.telegram.chatId) : '';
        await Settings.findOneAndUpdate(
            { userId },
            { $set: { 'telegram.chatId': String(chatId) } },
            { upsert: true }
        );
        console.log(`[Telegram] Linked chat ${chatId} to user ${userId}`);
        const send = (to, body) => fetch(`${tgBase()}/bot${token}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chat_id: to, text: body }),
            signal: AbortSignal.timeout(15000),
        }).catch(() => {});
        if (prevChat && prevChat !== String(chatId)) {
            await send(prevChat, 'Your Scanr alerts were moved to a different Telegram chat. If you did not do this, open Scanr → Settings → Telegram and reconnect.');
        }
        await send(chatId, 'Scanr alerts connected successfully!\n\nYou will now receive your selected notifications here.');
    } catch (err) {
        console.error('[Telegram] Error linking user:', err.message);
    }
}

async function startTelegramPolling() {
    let doc = null;
    try { doc = await AppSettings.findOne({ key: 'telegramBotToken' }).lean(); } catch (_) { return; }
    const secretBox = require('./utils/secretBox');
    // Stored tokens are encrypted at rest; legacy plaintext values still open correctly.
    const token = String(doc?.value ? secretBox.open(doc.value, require('./utils/credentials').aadFor('app', 'app-settings', 'telegramBotToken')) : (process.env.TELEGRAM_BOT_TOKEN || '')).trim();
    if (!token) {
        if (isPolling) stopTelegramPolling();
        console.log('[Telegram] No Bot Token configured in AppSettings or .env');
        return;
    }
    // Reuse the running poller only when the token is unchanged. Saving a new
    // token from Admin Settings must reconnect the bot and refresh its username.
    if (isPolling && token === currentToken) return;
    stopTelegramPolling();

    const gen = generation;
    currentToken = token;
    botUsername = await fetchBotMe(token);
    if (gen !== generation) return; // stopped while getMe was in flight
    if (!botUsername) {
        console.warn('[Telegram] Bot token was rejected by Telegram (getMe failed) - polling not started');
        currentToken = null;
        return;
    }
    isPolling = true;
    console.log(`[Telegram] Polling started for @${botUsername}`);

    let offset = 0;
    // Sequential long-polling: the next getUpdates only starts after the
    // previous one returns, so Telegram never answers with 409 Conflict.
    const loop = async () => {
        if (!isPolling || gen !== generation) return;
        try {
            const r = await fetch(`${tgBase()}/bot${token}/getUpdates?offset=${offset}&timeout=15`, { signal: AbortSignal.timeout(25000) });
            const j = await r.json();
            if (j.ok && Array.isArray(j.result) && j.result.length > 0) {
                for (const update of j.result) {
                    offset = Math.max(offset, Number(update.update_id) + 1);
                    await handleUpdate(token, update);
                }
            }
        } catch (e) { /* network hiccup: loop retries below */ }
        if (isPolling && gen === generation) pollingTimer = setTimeout(loop, 700);
    };
    loop();
}

function stopTelegramPolling() {
    generation++;
    if (pollingTimer) clearTimeout(pollingTimer);
    pollingTimer = null;
    isPolling = false;
    currentToken = null;
    botUsername = null;
}

function getBotUsername() { return botUsername; }
function getBotToken() { return currentToken; }

module.exports = { startTelegramPolling, stopTelegramPolling, getBotUsername, getBotToken, tgBase, handleUpdate };
