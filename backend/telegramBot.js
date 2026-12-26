const { Settings, AppSettings, User } = require('./models');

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
    // Deep link from the app: https://t.me/<bot>?start=user_<userId> arrives as "/start user_<userId>".
    const m = text.match(/^\/start(?:@\w+)?\s+user_([a-f0-9]{24})$/i);
    if (!m) return;
    const userId = m[1];
    try {
        const exists = await User.exists({ _id: userId });
        if (!exists) {
            console.warn(`[Telegram] /start for unknown user ${userId} ignored (chat ${chatId})`);
            return;
        }
        await Settings.findOneAndUpdate(
            { userId },
            { $set: { 'telegram.chatId': String(chatId) } },
            { upsert: true }
        );
        console.log(`[Telegram] Linked chat ${chatId} to user ${userId}`);
        await fetch(`${tgBase()}/bot${token}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                chat_id: chatId,
                text: 'Scanr alerts connected successfully!\n\nYou will now receive your selected notifications here.',
            }),
            signal: AbortSignal.timeout(15000),
        });
    } catch (err) {
        console.error('[Telegram] Error linking user:', err.message);
    }
}

async function startTelegramPolling() {
    let doc = null;
    try { doc = await AppSettings.findOne({ key: 'telegramBotToken' }).lean(); } catch (_) { return; }
    const token = String(doc?.value || process.env.TELEGRAM_BOT_TOKEN || '').trim();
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

module.exports = { startTelegramPolling, stopTelegramPolling, getBotUsername, getBotToken, tgBase };
