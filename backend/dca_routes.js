'use strict';

const express = require('express');
const router = express.Router();
const dcaBot = require('./dcaBot');
const { DcaBot, DcaDeal, BotLog, CustomIndicator, DemoAccount } = require('./models');
const strategyBot = require('./strategyBot');
const { normalizeEntryTriggerConfig, customIndicatorIdsFromConditions } = require('./utils/dcaTrigger');
const { requireProAccess, num, clamp, isObjectId, normalizeAccount } = require('./botRouteUtils');

const notFound = (res) => res.status(404).json({ ok: false, error: 'Not found' });
const SYMBOL_RE = /^[A-Z0-9_]{4,24}$/;

function parseConfig(body = {}) {
    const rawSymbol = String(body.symbol || '').trim().toUpperCase();
    if (!SYMBOL_RE.test(rawSymbol)) throw new Error('Choose a valid symbol (e.g. BTCUSDT or EUR_USD).');
    const { venue, exchangeAccount } = normalizeAccount(body.venue, body.exchangeAccount);
    const direction = body.direction === 'short' ? 'short' : 'long';
    const cfg = {
        name: String(body.name || '').trim().slice(0, 80) || `${rawSymbol} DCA`,
        venue, exchangeAccount, symbol: rawSymbol, direction,
        baseOrderSize: clamp(num(body.baseOrderSize, 0), 0, 1e8),
        safetyOrderSize: clamp(num(body.safetyOrderSize, 0), 0, 1e8),
        safetyOrderSizeScale: clamp(num(body.safetyOrderSizeScale, 1), 0.1, 20),
        maxSafetyOrders: Math.round(clamp(num(body.maxSafetyOrders, 5), 0, 20)),
        priceDeviationPct: clamp(num(body.priceDeviationPct, 0), 0, 90),
        priceDeviationScale: clamp(num(body.priceDeviationScale, 1), 0.1, 20),
        takeProfitPct: clamp(num(body.takeProfitPct, 0), 0, 500),
        stopLossPct: clamp(num(body.stopLossPct, 0), 0, 90),
        maxActiveDeals: 1,
        cooldownAfterCloseMinutes: Math.round(clamp(num(body.cooldownAfterCloseMinutes, 15), 0, 10080)),
        leverage: Math.round(clamp(num(body.leverage, 1), 1, 125)),
        ...normalizeEntryTriggerConfig(body),
    };
    if (!(cfg.baseOrderSize > 0)) throw new Error('Base order size must be greater than 0.');
    if (cfg.maxSafetyOrders > 0) {
        if (!(cfg.safetyOrderSize > 0)) throw new Error('First safety order size must be greater than 0.');
        if (!(cfg.priceDeviationPct > 0)) throw new Error('Price deviation % must be greater than 0.');
        if (!(cfg.safetyOrderSizeScale >= 1)) throw new Error('Safety order size scale must be at least 1.');
        if (!(cfg.priceDeviationScale >= 1)) throw new Error('Price deviation scale must be at least 1.');
    }
    if (!(cfg.takeProfitPct > 0)) throw new Error('Take profit % must be greater than 0.');
    if (body.maxActiveDeals !== undefined && body.maxActiveDeals !== null && body.maxActiveDeals !== '' && Number(body.maxActiveDeals) !== 1) throw new Error('DCA bots support one active deal at a time (max active deals must be 1).');
    if (venue === 'oanda' && !/^[A-Z]{3}_[A-Z]{3}$/.test(rawSymbol)) throw new Error('OANDA symbols look like EUR_USD.');
    if (venue === 'oanda' && !/_USD$/.test(rawSymbol)) throw new Error('OANDA bots support USD-quoted pairs like EUR_USD, GBP_USD or XAU_USD.');
    return cfg;
}

async function assertCustomIndicators(userId, cfg) {
    const ids = customIndicatorIdsFromConditions(cfg.entryConditions);
    if (!ids.length) return;
    const count = await CustomIndicator.countDocuments({ _id: { $in: ids }, userId });
    if (count !== ids.length) throw new Error('One of the selected custom indicators was not found in your Indicators.');
}

// GET /api/dca — list bots with active deal + stats
router.get('/', async (req, res) => {
    try {
        const bots = await DcaBot.find({ userId: req.session.userId }).sort({ createdAt: -1 }).lean();
        const ids = bots.map((b) => String(b._id));
        const deals = await DcaDeal.find({ dcaBotId: { $in: ids }, status: 'active' }).lean();
        const byBot = new Map(deals.map((d) => [String(d.dcaBotId), d]));
        res.json({ ok: true, bots: bots.map((b) => ({ ...b, activeDeal: byBot.get(String(b._id)) || null })) });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// POST /api/dca — create + deploy a DCA bot
router.post('/', async (req, res) => {
    if (!(await requireProAccess(req, res, 'DCA Bot'))) return;
    let cfg;
    try { cfg = parseConfig(req.body); await assertCustomIndicators(req.session.userId, cfg); } catch (e) { return res.status(400).json({ ok: false, error: e.message }); }
    let bot = null;
    try {
        // No live exchange connection for this market? Paper-trade the DCA bot on the
        // user's Scanr Demo account (when one exists) instead of failing with
        // "Connect Binance" / "Connect OANDA" — same rule for crypto and forex.
        const liveAccount = cfg.venue === 'oanda' ? 'oanda:live' : 'binance:mainnet';
        if (cfg.exchangeAccount === liveAccount) {
            const liveStore = await strategyBot.getExecutionStore(req.session.userId, cfg.venue, liveAccount).catch(() => null);
            if (!liveStore || liveStore.demo) {
                const hasDemo = await DemoAccount.exists({ userId: req.session.userId }).catch(() => null);
                if (hasDemo) cfg.exchangeAccount = 'demo:paper';
            }
        }
        await dcaBot.assertNoConflict(req.session.userId, cfg.symbol, cfg.venue, cfg.exchangeAccount);
        bot = await DcaBot.create({ userId: req.session.userId, ...cfg, status: 'stopped' });
        const result = await dcaBot.startBot(req.session.userId, bot._id);
        res.json({ ok: true, ...result });
    } catch (e) {
        // Only remove the freshly created bot when no deal was opened. If a base order
        // filled (a deal exists), keep the bot so its position stays tracked and protected.
        if (bot) {
            const active = await DcaDeal.exists({ dcaBotId: String(bot._id), status: 'active' }).catch(() => null);
            if (!active) await DcaBot.deleteOne({ _id: bot._id }).catch(() => {});
            else return res.json({ ok: true, bot: await DcaBot.findById(bot._id).lean(), activeDeal: await DcaDeal.findOne({ dcaBotId: String(bot._id), status: 'active' }).lean(), warning: e.message });
        }
        res.status(400).json({ ok: false, error: e.message });
    }
});

// PUT /api/dca/:id — edit config/name while stopped
router.put('/:id', async (req, res) => {
    if (!isObjectId(req.params.id)) return notFound(res);
    if (!(await requireProAccess(req, res, 'DCA Bot'))) return;
    try {
        const existing = await DcaBot.findOne({ _id: req.params.id, userId: req.session.userId }).lean();
        if (!existing) return notFound(res);
        if (existing.status !== 'stopped') return res.status(400).json({ ok: false, error: 'Stop the bot before changing its settings.' });
        let cfg;
        try { cfg = parseConfig({ ...existing, ...req.body }); await assertCustomIndicators(req.session.userId, cfg); } catch (e) { return res.status(400).json({ ok: false, error: e.message }); }
        try { await dcaBot.assertNoConflict(req.session.userId, cfg.symbol, cfg.venue, cfg.exchangeAccount, existing._id); } catch (e) { return res.status(400).json({ ok: false, error: e.message }); }
        // A changed trigger must start from a fresh baseline: the market may
        // already match the new condition when the bot is next started.
        await DcaBot.updateOne({ _id: existing._id }, { $set: { ...cfg, triggerState: null } });
        res.json({ ok: true, bot: await DcaBot.findById(existing._id).lean() });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

router.post('/:id/pause', async (req, res) => {
    if (!isObjectId(req.params.id)) return notFound(res);
    if (!(await requireProAccess(req, res, 'DCA Bot'))) return;
    try { res.json(await dcaBot.pauseBot(req.session.userId, req.params.id)); } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});
router.post('/:id/resume', async (req, res) => {
    if (!isObjectId(req.params.id)) return notFound(res);
    if (!(await requireProAccess(req, res, 'DCA Bot'))) return;
    try { res.json(await dcaBot.resumeBot(req.session.userId, req.params.id)); } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});
router.post('/:id/stop', async (req, res) => {
    if (!isObjectId(req.params.id)) return notFound(res);
    if (!(await requireProAccess(req, res, 'DCA Bot'))) return;
    try { res.json(await dcaBot.stopBot(req.session.userId, req.params.id)); } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});
router.post('/:id/close-deal', async (req, res) => {
    if (!isObjectId(req.params.id)) return notFound(res);
    if (!(await requireProAccess(req, res, 'DCA Bot'))) return;
    try { res.json(await dcaBot.closeDealNow(req.session.userId, req.params.id)); } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});
router.delete('/:id', async (req, res) => {
    if (!isObjectId(req.params.id)) return notFound(res);
    if (!(await requireProAccess(req, res, 'DCA Bot'))) return;
    try { res.json(await dcaBot.deleteBot(req.session.userId, req.params.id)); } catch (e) { res.status(/not found/i.test(e.message) ? 404 : 400).json({ ok: false, error: e.message }); }
});

router.get('/:id/deals', async (req, res) => {
    if (!isObjectId(req.params.id)) return notFound(res);
    try {
        const limit = Math.max(1, Math.min(200, parseInt(req.query.limit, 10) || 50));
        const deals = await DcaDeal.find({ userId: req.session.userId, dcaBotId: req.params.id }).sort({ openedAt: -1 }).limit(limit).lean();
        res.json({ ok: true, deals });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// POST /api/dca/preview — server-side worst-case preview (also used by tests)
router.post('/preview', async (req, res) => {
    try {
        const cfg = parseConfig(req.body);
        const price = num(req.body.price, 0);
        if (!(price > 0)) return res.status(400).json({ ok: false, error: 'price is required for the preview.' });
        res.json({ ok: true, preview: dcaBot.__test.previewDca(cfg, price) });
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

// GET /api/dca/logs?botId=&limit=
router.get('/logs', async (req, res) => {
    try {
        const filter = { userId: req.session.userId, botType: 'dca' };
        if (req.query.botId && isObjectId(req.query.botId)) filter.botId = String(req.query.botId);
        const limit = Math.max(1, Math.min(500, parseInt(req.query.limit, 10) || 100));
        const logs = await BotLog.find(filter).sort({ timestamp: -1 }).limit(limit).lean();
        logs.reverse();
        res.json({ ok: true, logs });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

module.exports = router;
module.exports.parseConfig = parseConfig;
