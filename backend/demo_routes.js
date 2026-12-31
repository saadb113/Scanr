'use strict';

const express = require('express');
const router = express.Router();
const demo = require('./demo_broker');
const notifications = require('./notifications');
const { BinanceStore, OandaStore, DemoAccount, Settings } = require('./models');
const { resolveActiveAccount } = require('./utils/activeAccount');

const DEMO_ACCOUNT_ID = 'demo:paper';

// C2 (DASH-29): which market mode a demo order/protection payload belongs to.
// Must mirror demo_broker.assetClassFor exactly, or the account guard checks
// the wrong mode's active account: explicit assetClass wins, market:'forex'
// is explicit, otherwise an underscore symbol (EUR_USD) is forex and anything
// else is crypto. (market:'spot'/'futures' is NOT explicit in the broker, so
// it must not force crypto here either.)
function inferDemoMode(body = {}) {
    const explicit = String(body?.assetClass || '').toLowerCase();
    if (explicit === 'forex' || explicit === 'crypto') return explicit;
    if (String(body?.market || '').toLowerCase() === 'forex') return 'forex';
    return String(body?.symbol || '').includes('_') ? 'forex' : 'crypto';
}

// Resolve which accounts exist for this user in one market mode and which one
// is active. `preferred` comes from Settings.activeAccount; an explicit choice
// wins when it exists, otherwise a connected live exchange wins over demo.
async function resolveTradingAccounts(userId, mode = 'crypto') {
    const [settings, binanceDoc, oandaDoc, demoExists] = await Promise.all([
        Settings.findOne({ userId }).select('activeAccount activeAccounts').lean().catch(() => null),
        BinanceStore.findOne({ userId }).select('connected apiKey apiSecret').lean().catch(() => null),
        OandaStore.findOne({ userId }).select('connected accountId apiToken').lean().catch(() => null),
        DemoAccount.exists({ userId }).catch(() => null),
    ]);
    const binanceConnected = Boolean(binanceDoc?.connected && binanceDoc?.apiKey && binanceDoc?.apiSecret);
    const oandaConnected = Boolean(oandaDoc?.connected && oandaDoc?.accountId && oandaDoc?.apiToken);
    const accounts = [];
    if (mode === 'forex') {
        if (oandaConnected) {
            accounts.push({ id: 'oanda:live', kind: 'live', exchange: 'oanda', env: 'live', label: 'OANDA Live', badge: 'LIVE' });
        }
    } else if (binanceConnected) {
        accounts.push({ id: 'binance:mainnet', kind: 'live', exchange: 'binance', env: 'mainnet', label: 'Binance Live', badge: 'LIVE' });
    }
    if (demoExists) {
        accounts.push({ id: DEMO_ACCOUNT_ID, kind: 'demo', exchange: 'demo', env: 'paper', label: 'Scanr Demo', badge: 'DEMO' });
    }
    // DASH-29: per-mode preference; live is never a silent fallback.
    const resolved = resolveActiveAccount({
        accounts,
        activeAccounts: settings?.activeAccounts || {},
        legacyPreferred: settings?.activeAccount || '',
        mode: mode === 'forex' ? 'forex' : 'crypto',
    });
    return {
        mode: mode === 'forex' ? 'forex' : 'crypto',
        active: resolved.active,
        needsSelection: resolved.needsSelection,
        selectionReason: resolved.reason || '',
        accounts,
        connections: { binance: binanceConnected, oanda: oandaConnected, demo: Boolean(demoExists) },
    };
}

async function publicDemoStatus(userId) {
    const [status, ctx] = await Promise.all([
        demo.status(userId),
        resolveTradingAccounts(userId, 'crypto'),
    ]);
    return { ...status, accountId: DEMO_ACCOUNT_ID, active: Boolean(status.connected && ctx.active === DEMO_ACCOUNT_ID) };
}

router.get('/trading-accounts', async (req, res) => {
    try {
        const mode = String(req.query.mode || '').toLowerCase() === 'forex' ? 'forex' : 'crypto';
        const data = await resolveTradingAccounts(req.appUserId || req.session.userId, mode);
        res.json({ ok: true, ...data });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

router.get('/demo-store', async (req, res) => {
    try {
        res.json(await publicDemoStatus(req.appUserId || req.session.userId));
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

router.post('/demo/account', async (req, res) => {
    try {
        const userId = req.appUserId || req.session.userId;
        const reset = req.body?.reset === true || req.body?.reset === 'true';
        const hadAccount = Boolean(await DemoAccount.exists({ userId }));
        // POST { reset: true } wipes positions/orders/history and restores the
        // starting balance. A plain POST creates the account when missing and
        // is a no-op when it already exists.
        await demo.createOrReset(userId, { reset: hadAccount && reset });
        await Settings.findOneAndUpdate(
            { userId },
            { $set: { activeAccount: DEMO_ACCOUNT_ID, 'activeAccounts.crypto': DEMO_ACCOUNT_ID, 'activeAccounts.forex': DEMO_ACCOUNT_ID } },
            { upsert: true, setDefaultsOnInsert: true },
        ).catch(() => {});
        const status = await publicDemoStatus(userId);
        res.json({ ok: true, created: !hadAccount, reset: hadAccount && reset, demo: status });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

router.delete('/demo-store', async (req, res) => {
    try {
        const userId = req.appUserId || req.session.userId;
        await demo.deleteAccount(userId);
        await Settings.updateOne({ userId, activeAccount: DEMO_ACCOUNT_ID }, { $set: { activeAccount: '' } }).catch(() => {});
        res.json({ ok: true, demo: await publicDemoStatus(userId) });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// ── Demo terminal (mirrors the Binance + OANDA terminal response shapes) ──────

router.get('/demo/terminal/account', async (req, res) => {
    try {
        const account = await demo.accountSummary(req.appUserId || req.session.userId);
        if (!account) return res.status(400).json({ ok: false, error: 'Scanr demo account is not created yet.' });
        res.json({ ok: true, account: { ...account, mode: 'demo', demo: true } });
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.get('/demo/terminal/positions', async (req, res) => {
    try {
        const positions = await demo.listPositions(req.appUserId || req.session.userId, req.query.assetClass);
        res.json({ ok: true, positions, exchange: 'demo', venue: 'demo', updatedAt: Date.now() });
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.get('/demo/terminal/orders', async (req, res) => {
    try {
        const orders = await demo.listOrders(req.appUserId || req.session.userId, req.query.assetClass);
        res.json({ ok: true, orders });
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.get('/demo/terminal/assets', async (req, res) => {
    try {
        const payload = await demo.assets(req.appUserId || req.session.userId, req.query.market || 'futures');
        if (!payload) return res.status(400).json({ ok: false, error: 'Scanr demo account is not created yet.' });
        res.json(payload);
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.get('/demo/terminal/history', async (req, res) => {
    try {
        const payload = await demo.history(req.appUserId || req.session.userId, req.query.days, req.query.assetClass);
        res.json(payload);
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.post('/demo/terminal/order', async (req, res) => {
    try {
        // TERM-18: payload names its account; stale/mismatched id is rejected.
        // C2: mode from assetClass/market/symbol — a demo-forex order must be
        // checked against the forex-mode active account, not crypto's.
        const mode = inferDemoMode(req.body || {});
        const acct = await require('./utils/accountGuard').verifyProtectionAccount(req, res, { mode, allowed: ['demo:paper'] });
        if (!acct) return undefined;
        if (req.body) req.body.assetClass = mode; // canonical: broker executes the mode the guard verified
        const result = await demo.placeOrder(req.appUserId || req.session.userId, req.body || {});
        if (result?.duplicate) return res.json(result); // TERM-07: no re-notify/re-journal
        try {
            const uid = String(req.appUserId || req.session.userId || '');
            const sym = String(result?.symbol || req.body?.symbol || '');
            // SYS-18: server-side receipt so order-summary notifications are verified.
            await require('./utils/orderReceipts').recordOrderReceipt(uid, {
                orderId: result?.orderId, symbol: sym, side: result?.side || req.body?.side, orderType: result?.orderType || req.body?.orderType,
                qty: result?.qty, price: result?.price, sl: result?.sl, tp: result?.tp, leverage: result?.leverage, market: 'demo',
            }).catch(() => {});
            const side = result?.side === 'Sell' ? 'Sell' : 'Buy';
            const bits = [
                result?.orderType || 'Market',
                `qty ${result?.qty ?? ''}`,
                result?.price ? `price ${Number(result.price).toLocaleString('en-US', { maximumFractionDigits: 6 })}` : '',
                'Scanr Demo',
                result?.leverage > 1 ? `${result.leverage}×` : '',
                result?.sl ? `SL ${result.sl}` : '',
                result?.tp ? `TP ${result.tp}` : '',
            ].filter(Boolean).join(' · ');
            notifications.notifyTrade(uid, {
                title: `Demo order placed: ${side} ${notifications.displaySymbol(sym)}`,
                body: bits,
                link: `/terminal?symbol=${encodeURIComponent(sym)}`,
                data: { symbol: sym, side, orderType: result?.orderType, qty: result?.qty, price: result?.price, sl: result?.sl, tp: result?.tp, market: 'demo' },
            }).catch(() => {});
        } catch (_) { /* never block the order response */ }
        res.json(result);
    } catch (e) { res.status(e.statusCode || 400).json({ ok: false, error: e.message, unknownOutcome: Boolean(e.unknownOutcome) }); }
});

router.post('/demo/terminal/close', async (req, res) => {
    try {
        // Stale-tab guard, mode-aware (C2): demo must still be the active
        // account for this payload's market mode.
        const mode = inferDemoMode(req.body || {});
        const acct = await require('./utils/accountGuard').verifyProtectionAccount(req, res, { mode, allowed: ['demo:paper'] });
        if (!acct) return undefined;
        if (req.body) req.body.assetClass = mode;
        const result = await demo.closePosition(req.appUserId || req.session.userId, req.body || {});
        res.json(result);
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.post('/demo/terminal/cancel', async (req, res) => {
    try {
        const mode = inferDemoMode(req.body || {});
        const acct = await require('./utils/accountGuard').verifyProtectionAccount(req, res, { mode, allowed: ['demo:paper'] });
        if (!acct) return undefined;
        if (req.body) req.body.assetClass = mode;
        const result = await demo.cancelOrder(req.appUserId || req.session.userId, req.body || {});
        res.json(result);
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.post('/demo/terminal/protection', async (req, res) => {
    try {
        // DASH-01: demo protection only applies while Scanr Demo is the active account,
        // and the submitted accountId must match it (stale tab → 409, nothing mutated).
        const mode = inferDemoMode(req.body || {});
        const acct = await require('./utils/accountGuard').verifyProtectionAccount(req, res, { mode, allowed: ['demo:paper'] });
        if (!acct) return undefined;
        if (req.body) req.body.assetClass = mode; // canonical: broker executes the mode the guard verified
        const result = await demo.setProtection(req.appUserId || req.session.userId, req.body || {});
        res.json(result);
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

module.exports = router;
module.exports.resolveTradingAccounts = resolveTradingAccounts;
module.exports.DEMO_ACCOUNT_ID = DEMO_ACCOUNT_ID;
module.exports.inferDemoMode = inferDemoMode;
