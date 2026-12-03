'use strict';

const express    = require('express');
const router     = express.Router();
const bot        = require('./strategyBot');
const { Strategy, BotTrade, BotLog } = require('./models');

const VALID_TIMEFRAMES = new Set(['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '1d']);

function normalizeTimeframe(value, fallback = '5m') {
    const tf = String(value || '').toLowerCase();
    return VALID_TIMEFRAMES.has(tf) ? tf : fallback;
}

function normalizeExtraTimeframes(primary, extras) {
    const first = normalizeTimeframe(primary);
    const list = Array.isArray(extras) ? extras : [];
    return [...new Set(
        list
            .map((tf) => normalizeTimeframe(tf, ''))
            .filter((tf) => tf && tf !== first)
    )].slice(0, 2);
}

function normalizeScanInterval(value, fallback = 30) {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.min(900, Math.max(15, Math.round(number)));
}

// GET /api/strategy — all strategies for user
router.get('/', async (req, res) => {
    try {
        const list = await Strategy.find({ userId: req.session.userId }).sort({ updatedAt: -1 }).lean();
        res.json({ ok: true, strategies: list });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// Note: specific named routes must come before /:id
// GET /api/strategy/bot/status
router.get('/bot/status', (req, res) => {
    res.json({ ok: true, ...bot.getStatus(req.session.userId) });
});

// GET /api/strategy/bot/log — in-memory log (recent, for initial load fallback)
router.get('/bot/log', (req, res) => {
    res.json({ ok: true, logs: bot.getLogs(req.session.userId) });
});

// GET /api/strategy/bot/logs — persistent logs from DB (supports ?from=&to=&strategyId=&limit=)
router.get('/bot/logs', async (req, res) => {
    try {
        const { from, to, strategyId, limit = '500' } = req.query;
        const filter = { userId: req.session.userId };
        if (strategyId) filter.strategyId = strategyId;
        if (from || to) {
            filter.timestamp = {};
            if (from) filter.timestamp.$gte = new Date(from);
            if (to)   filter.timestamp.$lte = new Date(to);
        }
        const logs = await BotLog.find(filter)
            .sort({ timestamp: -1 })
            .limit(Math.min(parseInt(limit) || 500, 2000))
            .lean();
        logs.reverse(); // oldest first for display
        res.json({ ok: true, logs, total: logs.length });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// DELETE /api/strategy/bot/logs — clear all DB logs for this user (optionally scoped to strategyId)
router.delete('/bot/logs', async (req, res) => {
    try {
        const { strategyId } = req.query;
        const filter = { userId: req.session.userId };
        if (strategyId) filter.strategyId = strategyId;
        const result = await BotLog.deleteMany(filter);
        res.json({ ok: true, deleted: result.deletedCount });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// GET /api/strategy/bot/trades — all bot trades for user (all strategies)
router.get('/bot/trades', async (req, res) => {
    try {
        const trades = await BotTrade.find({ userId: req.session.userId })
            .sort({ openedAt: -1 }).limit(500).lean();
        res.json({ ok: true, trades });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// DELETE /api/strategy/trades/clear — clear all closed bot trades for user
router.delete('/trades/clear', async (req, res) => {
    try {
        const result = await BotTrade.deleteMany({
            userId: req.session.userId,
            status: { $ne: 'open' },
        });
        const openCount = await BotTrade.countDocuments({ userId: req.session.userId, status: 'open' });
        res.json({ ok: true, deleted: result.deletedCount, openSkipped: openCount });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// POST /api/strategy — create new
router.post('/', async (req, res) => {
    try {
        const { name, blocks, pineScript, coins, timeframe, extraTimeframes, scanInterval, maxTradesPerDay, dailyDrawdownLimit, exchange } = req.body;
        const primaryTimeframe = normalizeTimeframe(timeframe);
        const s = await Strategy.create({
            userId: req.session.userId,
            name: name || 'My Strategy',
            blocks: blocks || { filters: [], conditions: [], actions: [] },
            pineScript: pineScript || '',
            coins: coins || [],
            timeframe: primaryTimeframe,
            extraTimeframes: normalizeExtraTimeframes(primaryTimeframe, extraTimeframes),
            scanInterval: normalizeScanInterval(scanInterval),
            maxTradesPerDay: maxTradesPerDay || 3,
            // Bug fix (Strategy Builder React migration): dailyDrawdownLimit was accepted by
            // PUT (which $sets the raw body) but silently dropped on create, so new strategies
            // always fell back to the schema default of 50 regardless of what the UI sent.
            dailyDrawdownLimit: dailyDrawdownLimit || 50,
            exchange: exchange === 'binance' ? 'binance' : 'bybit',
        });
        res.json({ ok: true, strategy: s });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// POST /api/strategy/close-trade/:tradeId — manually close an open position
router.post('/close-trade/:tradeId', async (req, res) => {
    try {
        const updated = await bot.closeTradeManually(req.session.userId, req.params.tradeId);
        res.json({ ok: true, trade: updated });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// PUT /api/strategy/:id — update
router.put('/:id', async (req, res) => {
    try {
        // Never let a client change ownership or activation through a plain
        // update. Activation is controlled by /activate and /stop.
        const allowedFields = [
            'name', 'blocks', 'pineScript', 'coins', 'timeframe', 'extraTimeframes',
            'scanInterval', 'maxTradesPerDay', 'dailyDrawdownLimit', 'tradingHoursFrom',
            'tradingHoursTo', 'exchange',
        ];
        const update = {};
        for (const field of allowedFields) {
            if (req.body[field] !== undefined) update[field] = req.body[field];
        }
        if (update.exchange !== undefined) {
            update.exchange = update.exchange === 'binance' ? 'binance' : 'bybit';
        }
        if (update.timeframe !== undefined) {
            update.timeframe = normalizeTimeframe(update.timeframe);
        }
        if (update.extraTimeframes !== undefined) {
            update.extraTimeframes = normalizeExtraTimeframes(update.timeframe || '5m', update.extraTimeframes);
        }
        if (update.scanInterval !== undefined) {
            update.scanInterval = normalizeScanInterval(update.scanInterval);
        }

        const s = await Strategy.findOneAndUpdate(
            { _id: req.params.id, userId: req.session.userId },
            { $set: update },
            { new: true, runValidators: true }
        );
        if (!s) return res.status(404).json({ ok: false, error: 'Not found' });
        res.json({ ok: true, strategy: s });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// DELETE /api/strategy/:id
router.delete('/:id', async (req, res) => {
    try {
        const userId = req.session.userId;
        const s = await Strategy.findOne({ _id: req.params.id, userId });
        if (!s) return res.status(404).json({ ok: false, error: 'Not found' });
        if (s.isActive) return res.status(400).json({ ok: false, error: 'Stop the bot first before deleting this strategy' });
        await Strategy.deleteOne({ _id: s._id });
        await BotTrade.deleteMany({ userId, strategyId: String(s._id) });
        await BotLog.deleteMany({ userId, strategyId: String(s._id) });
        res.json({ ok: true });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// POST /api/strategy/:id/activate — start bot
router.post('/:id/activate', async (req, res) => {
    try {
        const s = await Strategy.findOne({ _id: req.params.id, userId: req.session.userId }).lean();
        if (!s) return res.status(404).json({ ok: false, error: 'Not found' });
        const result = await bot.startBot(req.session.userId, req.params.id);
        res.json(result);
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// POST /api/strategy/:id/stop — stop bot
router.post('/:id/stop', async (req, res) => {
    try {
        const result = await bot.stopBot(req.session.userId);
        res.json(result);
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// GET /api/strategy/:id/trades — bot trade history
router.get('/:id/trades', async (req, res) => {
    try {
        const trades = await BotTrade.find({
            userId: req.session.userId,
            strategyId: req.params.id,
        }).sort({ openedAt: -1 }).limit(200).lean();
        res.json({ ok: true, trades });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

module.exports = router;
