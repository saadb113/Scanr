'use strict';

const express = require('express');
const router = express.Router();
const dcaBot = require('./dcaBot');
const botBroker = require('./botBroker');
const instruments = require('./instruments');
const { DcaBot, DcaDeal, BotLog, CustomIndicator } = require('./models');
const strategyBot = require('./strategyBot');
const { normalizeEntryTriggerConfig, customIndicatorIdsFromConditions } = require('./utils/dcaTrigger');
const { requireProAccess, num, clamp, isObjectId, normalizeAccount } = require('./botRouteUtils');

const notFound = (res) => res.status(404).json({ ok: false, error: 'Not found' });
const SYMBOL_RE = /^[A-Z0-9_]{4,24}$/;

// DCA-29: a shape-valid but unknown / delisted / wrong-venue symbol must be rejected
// at deploy (and edit) time — not accepted and left to fail every poll once running.
async function assertSymbolTradable(userId, cfg) {
    const mongoose = require('mongoose');
    let inst = instruments.seedInstrumentFor(cfg.symbol);
    if (!inst && mongoose.connection && mongoose.connection.readyState === 1) {
        try { inst = await instruments.getInstrument(cfg.symbol); } catch (_) { inst = null; }
    }
    if (!inst) throw new Error(`"${cfg.symbol}" is not a known instrument — check the symbol.`);
    const isForexInst = inst.assetClass === 'forex';
    if (cfg.venue === 'oanda' && !isForexInst) throw new Error(`"${cfg.symbol}" is not an OANDA forex/metals instrument.`);
    if (cfg.venue !== 'oanda' && isForexInst) throw new Error(`"${cfg.symbol}" is a forex symbol — deploy it on the OANDA venue instead.`);
    let broker;
    try { broker = await botBroker.getBroker(userId, cfg.venue, cfg.exchangeAccount); }
    catch (e) { throw new Error(e.message || 'Execution account is not connected.'); }
    let filters = null;
    try { filters = await broker.getFilters(cfg.symbol); }
    catch (e) { throw new Error(`"${cfg.symbol}" is not tradable on ${cfg.venue === 'oanda' ? 'OANDA' : 'Binance'} right now (${e.message || 'unknown symbol'}).`); }
    if (!filters || !(Number(filters.stepSize) > 0) || !(Number(filters.tickSize) > 0)) {
        throw new Error(`"${cfg.symbol}" is not tradable on ${cfg.venue === 'oanda' ? 'OANDA' : 'Binance'} right now (no market filters returned).`);
    }
    return true;
}

function parseConfig(body = {}) {
    const rawSymbol = String(body.symbol || '').trim().toUpperCase();
    if (!SYMBOL_RE.test(rawSymbol)) throw new Error('Choose a valid symbol (e.g. BTCUSDT or EUR_USD).');
    const { venue, exchangeAccount } = normalizeAccount(body.venue, body.exchangeAccount);
    if (body.direction !== 'long' && body.direction !== 'short') throw new Error('Choose a direction: long or short.');
    const direction = body.direction;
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
        allowUnderfunded: body.allowUnderfunded === true, // DCA-14 explicit override only
        netTakeProfit: body.netTakeProfit !== false, // DCA-15 default on
        feeRatePct: clamp(num(body.feeRatePct, 0), 0, 5),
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
    // Cross-field ladder validation [DCA-13]: every computed safety trigger,
    // take-profit and stop-loss must be a positive price. The maths is linear in
    // the base price, so validating at a unit price (100) is exact for any price.
    const plan = dcaBot.__test.previewDca(cfg, 100);
    for (const s of plan.safetyOrders) {
        if (!(s.triggerPrice > 0)) throw new Error(`Price deviation and scale push safety order ${s.level} to a zero or negative price. Lower the deviation/scale or the number of safety orders.`);
        if (!(s.size > 0)) throw new Error(`Safety order ${s.level} size is zero.`);
    }
    if (!(plan.takeProfitAtBase > 0) || !(plan.takeProfitIfAllFilled > 0)) throw new Error('Take profit % is too large for this direction — it would set a zero or negative take-profit price.');
    if (cfg.stopLossPct > 0 && (!(plan.stopLossAtBase > 0) || !(plan.stopLossIfAllFilled > 0))) throw new Error('Stop loss % is too large for this direction — it would set a zero or negative stop price.');
    // DCA-13: hard ceiling on total ladder notional — per-field clamps alone
    // accepted astronomical ladders (1e8 base × scaled safeties) that could
    // never be funded and would fail on margin every poll.
    const ladderCap = Math.max(1000, Number(process.env.DCA_MAX_LADDER_NOTIONAL) || 1e8);
    if (plan.totalCapital > ladderCap) throw new Error(`Total ladder notional ${Math.round(plan.totalCapital)} exceeds the maximum of ${ladderCap}. Reduce base/safety sizes, size scale, or safety orders.`);
    return cfg;
}

async function assertCustomIndicators(userId, cfg) {
    const ids = customIndicatorIdsFromConditions(cfg.entryConditions);
    if (!ids.length) { cfg.entryIndicatorSnapshot = []; return; }
    const defs = await CustomIndicator.find({ _id: { $in: ids }, userId }).lean();
    const found = new Set((defs || []).map((d) => String(d._id).toLowerCase()));
    if (!ids.every((id) => found.has(String(id).toLowerCase()))) throw new Error('One of the selected custom indicators was not found in your Indicators.');
    // DCA-11: freeze the definitions at save/deploy time so later edits/deletes cannot
    // change or break the running bot's trigger.
    cfg.entryIndicatorSnapshot = JSON.parse(JSON.stringify(defs || []));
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
        // Never silently trade paper money when live was chosen (or live money when
        // paper was chosen). A live request without a connected live account fails
        // with a clear message; the UI offers Scanr Demo as an explicit choice.
        const liveAccount = cfg.venue === 'oanda' ? 'oanda:live' : 'binance:mainnet';
        if (cfg.exchangeAccount === liveAccount) {
            const liveStore = await strategyBot.getExecutionStore(req.session.userId, cfg.venue, liveAccount).catch(() => null);
            if (!liveStore || liveStore.demo) {
                return res.status(400).json({ ok: false, error: `Connect ${cfg.venue === 'oanda' ? 'OANDA Live' : 'Binance'} in Settings → Integrations, or choose Scanr Demo (paper) as the account to paper-trade this bot.` });
            }
        }
        await assertSymbolTradable(req.session.userId, cfg);
        await dcaBot.assertNoConflict(req.session.userId, cfg.symbol, cfg.venue, cfg.exchangeAccount);
        bot = await DcaBot.create({ userId: req.session.userId, ...cfg, status: 'stopped' });
        const result = await dcaBot.startBot(req.session.userId, bot._id);
        // DCA-30: surface the explicit outcome; a failed first poll keeps the
        // bot in error state (returned here) instead of deleting it.
        if (result && result.ok === false) return res.status(400).json({ ok: false, outcome: result.outcome || 'error', error: result.error, bot: result.bot || await DcaBot.findById(bot._id).lean() });
        res.json({ ok: true, ...result });
    } catch (e) {
        // DCA-30: never delete a freshly created bot on failure — its config and
        // logs are kept (stopped/error) for inspection and retry. Only an
        // explicit user delete removes it.
        if (bot) {
            const activeDeal = await DcaDeal.findOne({ dcaBotId: String(bot._id), status: 'active' }).lean().catch(() => null);
            if (activeDeal) return res.json({ ok: true, outcome: 'deal_opened', bot: await DcaBot.findById(bot._id).lean(), activeDeal, warning: e.message });
            await DcaBot.updateOne({ _id: bot._id }, { $set: { status: 'error', lastError: e.message } }).catch(() => {});
            return res.status(400).json({ ok: false, outcome: 'error', error: e.message, bot: await DcaBot.findById(bot._id).lean() });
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
        // A stopped bot may still own an active deal with resting exchange orders.
        // Those must be reconciled with the config that opened them, so while a deal
        // is live only cosmetic fields (name) may change; close the deal first.
        const activeDeal = await DcaDeal.exists({ dcaBotId: String(existing._id), status: 'active' });
        if (activeDeal) {
            const editable = ['name'];
            const touchesConfig = Object.keys(req.body || {}).some((k) => !editable.includes(k));
            if (touchesConfig) return res.status(409).json({ ok: false, error: 'This bot still has an active deal with resting orders. Close the deal before changing its trading settings (only the name can be edited now).' });
        }
        let cfg;
        try { cfg = parseConfig({ ...existing, ...req.body }); await assertCustomIndicators(req.session.userId, cfg); } catch (e) { return res.status(400).json({ ok: false, error: e.message }); }
        // DCA-29: edits (symbol / venue / account) go through the same tradability check.
        try { await assertSymbolTradable(req.session.userId, cfg); } catch (e) { return res.status(400).json({ ok: false, error: e.message }); }
        try { await dcaBot.assertNoConflict(req.session.userId, cfg.symbol, cfg.venue, cfg.exchangeAccount, existing._id); } catch (e) { return res.status(400).json({ ok: false, error: e.message }); }
        // Editing and polling must not interleave. The engine exposes its per-bot lock.
        const result = await dcaBot.withBotLock(String(existing._id), async () => {
            const fresh = await DcaBot.findOne({ _id: existing._id, userId: req.session.userId }).lean();
            if (!fresh) throw new Error('Bot not found.');
            if (fresh.status !== 'stopped') throw new Error('Stop the bot before changing its settings.');
            // A changed trigger must start from a fresh baseline: the market may
            // already match the new condition when the bot is next started.
            await DcaBot.updateOne({ _id: fresh._id }, { $set: { ...cfg, triggerState: null } });
            return DcaBot.findById(fresh._id).lean();
        });
        res.json({ ok: true, bot: result });
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

// Kill switches (pause / stop / close-deal / delete) are never licence-gated.
router.post('/:id/pause', async (req, res) => {
    if (!isObjectId(req.params.id)) return notFound(res);
    try { res.json(await dcaBot.pauseBot(req.session.userId, req.params.id)); } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});
router.post('/:id/resume', async (req, res) => {
    if (!isObjectId(req.params.id)) return notFound(res);
    if (!(await requireProAccess(req, res, 'DCA Bot'))) return;
    try { res.json(await dcaBot.resumeBot(req.session.userId, req.params.id)); } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});
router.post('/:id/stop', async (req, res) => {
    if (!isObjectId(req.params.id)) return notFound(res);
    try { res.json(await dcaBot.stopBot(req.session.userId, req.params.id)); } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});
router.post('/:id/protection', async (req, res) => {
    if (!isObjectId(req.params.id)) return notFound(res);
    try { res.json(await dcaBot.setProtectionDisabled(req.session.userId, req.params.id, req.body?.disabled === true)); } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});
router.post('/:id/close-deal', async (req, res) => {
    if (!isObjectId(req.params.id)) return notFound(res);
    try { res.json(await dcaBot.closeDealNow(req.session.userId, req.params.id)); } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});
router.delete('/:id', async (req, res) => {
    if (!isObjectId(req.params.id)) return notFound(res);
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
        res.json({ ok: true, preview: dcaBot.__test.previewDca(cfg, price, req.body.filters || null) });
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
module.exports.assertSymbolTradable = assertSymbolTradable;
