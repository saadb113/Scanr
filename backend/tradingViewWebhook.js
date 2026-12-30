'use strict';

const crypto = require('crypto');
const {
    TradingViewWebhook,
    ExternalSignal,
    Settings,
    BotTrade,
    BotLog,
    User,
} = require('./models');
const {
    placeExternalOrder,
    closeExternalPosition,
    getLastPrice,
    getBybitStoreForUser,
    getBybitPositions,
} = require('./strategyBot');
const { sendDiscordAlert } = require('./discordNotifier');
const { sendTelegramMessage } = require('./telegramNotifier');

const alertWindows = new Map();

// Signals older than this are ignored by the strategy engine. TradingView
// alerts arrive on bar close, so ten minutes is plenty for the next scan.
const SIGNAL_TTL_MS = 10 * 60 * 1000;

function normalizeSignalName(value) {
    return String(value || '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]/g, '')
        .slice(0, 60) || 'default';
}

function newToken() {
    return crypto.randomBytes(24).toString('base64url');
}

function allowAlert(token) {
    const now = Date.now();
    const recent = (alertWindows.get(token) || []).filter((stamp) => now - stamp < 60_000);
    if (recent.length >= 60) return false;
    recent.push(now);
    alertWindows.set(token, recent);
    if (alertWindows.size > 1000) {
        for (const [key, values] of alertWindows) {
            if (!values.length || now - values[values.length - 1] > 60_000) alertWindows.delete(key);
        }
    }
    return true;
}

async function getOrCreate(userId) {
    let doc = await TradingViewWebhook.findOne({ userId });
    if (doc) return doc;
    try {
        doc = await TradingViewWebhook.create({ userId, token: newToken() });
    } catch (error) {
        // Two first-load requests can race on the unique userId index.
        if (error?.code === 11000) {
            doc = await TradingViewWebhook.findOne({ userId });
        } else {
            throw error;
        }
    }
    return doc;
}

function normalizeSymbol(value) {
    let raw = String(value || '')
        .trim()
        .toUpperCase()
        .split(':')
        .pop()
        .trim();
    // OANDA instruments use canonical BASE_QUOTE symbols. TradingView tickers
    // often omit the underscore (EURUSD) or add a broker suffix (EURUSD+).
    raw = raw.replace(/[!+].*$/, '');
    if (/^[A-Z0-9]{2,6}_[A-Z0-9]{2,5}$/.test(raw)) return raw;
    const compact = raw
        .replace(/\.(P|PERP|PERPETUAL)$/, '')
        .replace(/[^A-Z0-9]/g, '')
        .replace(/(PERP|PERPETUAL)$/, '')
        .replace(/P$/, '');
    if (/^[A-Z]{6}$/.test(compact)) {
        const base = compact.slice(0, 3);
        const quote = compact.slice(3);
        const currencies = new Set(['USD', 'EUR', 'GBP', 'JPY', 'AUD', 'NZD', 'CAD', 'CHF']);
        const metals = new Set(['XAU', 'XAG', 'XPT', 'XPD']);
        if (currencies.has(quote) || currencies.has(base) || metals.has(base)) return `${base}_${quote}`;
    }
    return /^[A-Z0-9]{3,20}$/.test(compact) ? compact : '';
}

function normalizeAction(value) {
    const action = String(value || '').trim().toLowerCase();
    if (['buy', 'long', 'enter_long', 'enterlong'].includes(action)) return 'buy';
    if (['sell', 'short', 'enter_short', 'entershort'].includes(action)) return 'sell';
    if (['close', 'exit', 'flat', 'close_all'].includes(action)) return 'close';
    return '';
}

function parseAlertBody(body) {
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;

    const text = String(body || '').trim();
    if (!text) return {};

    try {
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch (_) { /* fall through to plain text */ }

    const fields = {};
    for (const part of text.split(/[\n&,]+/)) {
        const match = part.trim().match(/^([A-Za-z_][A-Za-z0-9_]*)\s*[:=]\s*(.+)$/);
        if (match) fields[match[1].toLowerCase()] = match[2].trim().replace(/^["']|["']$/g, '');
    }
    if (Object.keys(fields).length) return fields;

    const words = text.split(/\s+/);
    if (words.length >= 2 && normalizeAction(words[0])) {
        return { action: words[0], symbol: words[1] };
    }

    return {};
}

function webhookUrl(req, token) {
    const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() || req.protocol || 'https';
    const host = String(req.headers['x-forwarded-host'] || req.get('host') || '').split(',')[0].trim();
    return `${proto}://${host}/api/webhook/tradingview/${token}`;
}

function publicConfig(req, doc, hasBybit) {
    return {
        token: doc.token,
        url: webhookUrl(req, doc.token),
        enabled: doc.enabled,
        mode: doc.mode,
        defaultSymbol: doc.defaultSymbol,
        defaultQty: doc.defaultQty,
        maxQty: doc.maxQty,
        lastAlertAt: doc.lastAlertAt,
        lastAction: doc.lastAction,
        lastSymbol: doc.lastSymbol,
        lastSignalName: doc.lastSignalName || '',
        lastError: doc.lastError,
        alertCount: doc.alertCount,
        hasBybit,
    };
}

async function getConfig(req, res) {
    try {
        const userId = req.session.userId;
        const doc = await getOrCreate(userId);
        const store = await getBybitStoreForUser(userId);
        res.json({ ok: true, webhook: publicConfig(req, doc, Boolean(store)) });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
}

async function saveConfig(req, res) {
    try {
        const userId = req.session.userId;
        const doc = await getOrCreate(userId);
        const body = req.body || {};

        if (typeof body.enabled === 'boolean') doc.enabled = body.enabled;
        // Direct execution ("trade" mode) was Bybit-only and has been removed.
        if (body.mode === 'trade') {
            return res.status(400).json({ ok: false, error: 'Direct trade execution is no longer supported. Use Alert only or Use in strategy (Binance).' });
        }
        if (['alert', 'strategy'].includes(body.mode)) doc.mode = body.mode;

        if (body.defaultSymbol !== undefined) {
            doc.defaultSymbol = normalizeSymbol(body.defaultSymbol);
        }
        if (body.defaultQty !== undefined) {
            const qty = Number(body.defaultQty);
            if (!Number.isFinite(qty) || qty < 0) return res.status(400).json({ ok: false, error: 'defaultQty must be a positive number.' });
            doc.defaultQty = qty;
        }
        if (body.maxQty !== undefined) {
            const max = Number(body.maxQty);
            if (!Number.isFinite(max) || max < 0) return res.status(400).json({ ok: false, error: 'maxQty must be a positive number.' });
            doc.maxQty = max;
        }

        await doc.save();
        const store = await getBybitStoreForUser(userId);
        res.json({ ok: true, webhook: publicConfig(req, doc, Boolean(store)) });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
}

async function rotateToken(req, res) {
    try {
        const userId = req.session.userId;
        const doc = await getOrCreate(userId);
        doc.token = newToken();
        await doc.save();
        const store = await getBybitStoreForUser(userId);
        res.json({ ok: true, webhook: publicConfig(req, doc, Boolean(store)) });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
}

async function logSignal(userId, level, message) {
    await BotLog.create({
        userId,
        strategyId: 'tradingview-webhook',
        level,
        message,
    }).catch(() => {});
}

async function notifyUser(userId, text) {
    try {
        const settings = await Settings.findOne({ userId }).lean();
        const discord = settings?.discord;
        const webhook = require('./utils/secretBox').open(discord?.webhookUrl || '');
        if (webhook && discord?.alerts?.strategyBotAlerts !== false) {
            sendDiscordAlert(webhook, {
                title: '📡 TradingView Signal',
                color: 0x2b7fff,
                description: text,
                timestamp: new Date().toISOString(),
            }).catch(() => {});
        }
        const telegram = settings?.telegram;
        if (telegram?.chatId && telegram?.alerts?.strategyBotAlerts !== false) {
            // SYS-18: admin-global bot token only; per-user settings hold just the chat id.
            sendTelegramMessage(require('./telegramBot').getBotToken(), telegram.chatId, text).catch(() => {});
        }
    } catch (_) { /* notifications must never block execution */ }
}

function formatSignal(signal) {
    const name = signal.name && signal.name !== 'default' ? ` "${signal.name}"` : '';
    const qty = signal.qty ? ` qty ${signal.qty}` : '';
    const price = signal.price ? ` @ ${signal.price}` : '';
    return `TradingView${name} ${signal.action.toUpperCase()} ${signal.symbol}${qty}${price}`;
}

async function executeSignal(doc, signal) {
    const userId = doc.userId;
    const label = formatSignal(signal);

    try {
        if (signal.action === 'close') {
            const openWebhookTrade = await BotTrade.findOne({
                userId,
                strategyId: 'tradingview-webhook',
                symbol: signal.symbol,
                status: 'open',
            }).lean();
            if (!openWebhookTrade) {
                const text = `ℹ️ ${label} — no open TradingView position to close`;
                await logSignal(userId, 'info', text);
                await notifyUser(userId, text);
                return;
            }

            const result = await closeExternalPosition(userId, signal.symbol);
            await BotTrade.updateMany(
                { userId, strategyId: 'tradingview-webhook', symbol: signal.symbol, status: 'open' },
                { status: 'closed', closedAt: new Date(), exitPrice: result.price || null, pnl: 0 }
            );
            const text = result.closed ? `✅ ${label} — position closed` : `ℹ️ ${label} — no Bybit position found`;
            await logSignal(userId, result.closed ? 'trade' : 'info', text);
            await notifyUser(userId, text);
            return;
        }

        const existing = await BotTrade.findOne({
            userId,
            strategyId: 'tradingview-webhook',
            symbol: signal.symbol,
            status: 'open',
        }).lean();
        if (existing) {
            const text = `⚠️ ${label} ignored — a TradingView position is already open for ${signal.symbol}`;
            await logSignal(userId, 'warn', text);
            await notifyUser(userId, text);
            return;
        }

        const store = await getBybitStoreForUser(userId);
        if (!store) throw new Error('Bybit API credentials are not configured.');

        let positions;
        try {
            positions = await getBybitPositions(store);
        } catch (error) {
            throw new Error(`Could not verify Bybit positions: ${error.message}`);
        }
        if (positions.some((position) => String(position.symbol).toUpperCase() === signal.symbol)) {
            const text = `⚠️ ${label} ignored — Bybit already has an open ${signal.symbol} position`;
            await logSignal(userId, 'warn', text);
            await notifyUser(userId, text);
            return;
        }

        const side = signal.action === 'buy' ? 'Buy' : 'Sell';
        const order = await placeExternalOrder(userId, {
            symbol: signal.symbol,
            side,
            qty: signal.qty,
            sl: signal.sl,
            tp: signal.tp,
        });

        const entryPrice = signal.price || order.price || await getLastPrice(signal.symbol) || 0;
        await BotTrade.create({
            userId,
            strategyId: 'tradingview-webhook',
            symbol: signal.symbol,
            side: signal.action === 'buy' ? 'LONG' : 'SHORT',
            entryPrice,
            sl: signal.sl,
            tp: signal.tp,
            quantity: signal.qty,
            status: 'open',
            conditionsMet: {
                source: 'tradingview',
                action: signal.action,
                message: signal.message || '',
            },
        });

        const text = `✅ ${label} — ${side.toUpperCase()} filled${entryPrice ? ` near ${entryPrice}` : ''}`;
        await logSignal(userId, 'trade', text);
        await notifyUser(userId, text);
    } catch (error) {
        const message = String(error.message || 'TradingView execution failed').slice(0, 400);
        await TradingViewWebhook.updateOne({ _id: doc._id }, { lastError: message }).catch(() => {});
        await logSignal(userId, 'error', `❌ ${label} — ${message}`);
        await notifyUser(userId, `❌ ${label} — ${message}`);
    }
}

async function handleAlert(req, res) {
    try {
        const token = String(req.params.token || '').trim();
        const doc = await TradingViewWebhook.findOne({ token });
        if (!doc) return res.status(404).json({ ok: false, error: 'Webhook not found.' });
        if (!doc.enabled) return res.status(403).json({ ok: false, error: 'Webhook is disabled.' });
        if (doc.mode === 'trade') return res.status(400).json({ ok: false, error: 'Direct trade execution is no longer supported. Use Alert only or Use in strategy.' });
        if (!allowAlert(token)) return res.status(429).json({ ok: false, error: 'Too many alerts. Please wait a minute.' });

        const account = await User.findById(doc.userId).select('role licenseStatus licenseExpiresAt').lean();
        if (!account) return res.status(403).json({ ok: false, error: 'Account not available.' });
        if (account.role !== 'admin') {
            if (account.licenseStatus === 'suspended') return res.status(403).json({ ok: false, error: 'License is not active.' });
            if (account.licenseExpiresAt && new Date() > new Date(account.licenseExpiresAt)) {
                return res.status(403).json({ ok: false, error: 'License has expired.' });
            }
        }

        const body = parseAlertBody(req.body);
        const action = normalizeAction(body.action);
        const symbol = normalizeSymbol(body.symbol || body.ticker || doc.defaultSymbol);
        if (!action) return res.status(400).json({ ok: false, error: 'Missing or invalid action. Use buy, sell, or close.' });
        if (!symbol) return res.status(400).json({ ok: false, error: 'Missing or invalid symbol. Use a Bybit symbol such as BTCUSDT.' });

        // Only direct execution needs a quantity. Alert and strategy signals
        // use the strategy's own position-size block.
        const needsQty = doc.mode === 'trade' && action !== 'close';
        const qty = body.qty !== undefined ? Number(body.qty) : Number(doc.defaultQty);
        if (needsQty && (!Number.isFinite(qty) || qty <= 0)) {
            return res.status(400).json({ ok: false, error: 'Quantity is required. Add qty to the alert or set a default quantity in Scanr.' });
        }
        if (needsQty && doc.maxQty > 0 && qty > doc.maxQty) {
            return res.status(400).json({ ok: false, error: `Quantity ${qty} exceeds the configured maximum of ${doc.maxQty}.` });
        }

        const numeric = (value, positiveOnly = false) => {
            if (value === undefined || value === null || String(value).trim() === '') return null;
            const number = Number(value);
            if (!Number.isFinite(number)) return null;
            if (positiveOnly && number <= 0) return null;
            return number;
        };
        const price = numeric(body.price, true);
        const sl = numeric(body.sl, true);
        const tp = numeric(body.tp, true);
        const signalName = normalizeSignalName(body.signal || body.name || body.indicator);
        const usableQty = Number.isFinite(qty) && qty > 0 && action !== 'close' ? qty : null;
        const signal = {
            name: signalName,
            action,
            symbol,
            qty: usableQty,
            price,
            sl,
            tp,
            message: String(body.message || body.note || '').slice(0, 300),
        };

        const receivedAt = new Date();
        let storedSignal = null;
        try {
            // A newer alert replaces an older, still-unused signal with the
            // same name/symbol/action. This also makes TradingView retries
            // idempotent instead of queuing a second trade.
            if (doc.mode === 'strategy') {
                await ExternalSignal.updateMany(
                    { userId: doc.userId, signal: signalName, symbol, action, consumedAt: null },
                    { $set: { consumedAt: receivedAt, consumedBy: 'superseded' } }
                );
            }
            storedSignal = await ExternalSignal.create({
                userId: doc.userId,
                source: 'tradingview',
                signal: signalName,
                symbol,
                action,
                price,
                sl,
                tp,
                message: signal.message,
                receivedAt,
                expiresAt: new Date(receivedAt.getTime() + SIGNAL_TTL_MS),
                // Only "Use in strategy" queues an actionable signal. Alert-only
                // and direct-trade alerts are stored for audit but consumed
                // immediately, so a strategy can never double-trade them.
                consumedAt: doc.mode === 'strategy' ? null : receivedAt,
                consumedBy: doc.mode === 'strategy' ? '' : (doc.mode === 'trade' ? 'tradingview-webhook' : 'alert-only'),
            });
        } catch (error) {
            if (doc.mode === 'strategy') {
                return res.status(500).json({ ok: false, error: 'Could not queue the signal for strategy.' });
            }
        }

        await TradingViewWebhook.updateOne(
            { _id: doc._id },
            {
                $set: {
                    lastAlertAt: receivedAt,
                    lastAction: action,
                    lastSymbol: symbol,
                    lastSignalName: signalName,
                    lastError: '',
                },
                $inc: { alertCount: 1 },
            }
        );

        if (doc.mode === 'alert') {
            const text = `📡 ${formatSignal(signal)} (alert only)`;
            await logSignal(doc.userId, 'signal', text);
            await notifyUser(doc.userId, text);
            return res.json({ ok: true, mode: 'alert', action, symbol, signal: signalName });
        }

        if (doc.mode === 'strategy') {
            const text = `📡 ${formatSignal(signal)} queued for strategy`;
            await logSignal(doc.userId, 'signal', text);
            return res.json({
                ok: true,
                mode: 'strategy',
                queued: true,
                signal: signalName,
                action,
                symbol,
                expiresAt: storedSignal?.expiresAt || null,
            });
        }

        // TradingView expects a fast response. Queue the Bybit call so a slow
        // exchange API never causes the alert to be retried.
        res.json({ ok: true, mode: 'trade', queued: true, action, symbol, qty: signal.qty });
        setImmediate(() => { executeSignal(doc, signal).catch(() => {}); });
    } catch (e) {
        res.status(500).json({ ok: false, error: 'Could not process the webhook.' });
    }
}

module.exports = {
    getConfig,
    saveConfig,
    rotateToken,
    handleAlert,
    __test: { parseAlertBody, normalizeAction, normalizeSymbol, normalizeSignalName, SIGNAL_TTL_MS },
};
