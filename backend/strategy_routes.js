'use strict';

const express    = require('express');
const router     = express.Router();
const bot        = require('./strategyBot');
const { Strategy, BotTrade, BotLog, StrategyBacktest } = require('./models');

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
    return Math.min(86400, Math.max(1, Math.round(number)));
}

function normalizeMaxTrades(value, fallback = 3) {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.min(100, Math.max(1, Math.round(number)));
}

function normalizeMaxConcurrentPositions(value, fallback = 1) {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.min(20, Math.max(1, Math.round(number)));
}

// Connected-account id used by the bot. Scanr trades only on Binance now:
// "binance:mainnet" or "binance:testnet". Anything else is rejected so a typo
// can never silently route orders to the wrong account.
function normalizeExchangeAccount(value) {
    const raw = String(value || '').trim().toLowerCase();
    if (!raw) return '';
    const [exchange, env] = raw.split(':');
    if (exchange !== 'binance') return '';
    return `binance:${env === 'testnet' ? 'testnet' : 'mainnet'}`;
}

function exchangeFromAccount(account, fallback = 'binance') {
    return 'binance';
}

// GET /api/strategy — all strategies for user
router.get('/', async (req, res) => {
    try {
        const list = await Strategy.find({ userId: req.session.userId }).sort({ updatedAt: -1 }).lean();
        res.json({ ok: true, strategies: list });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// Note: specific named routes must come before /:id
// GET /api/strategy/performance — per-strategy bot results and latest backtest
router.get('/performance', async (req, res) => {
    try {
        const userId = req.session.userId;
        const strategies = await Strategy.find({ userId })
            .select('_id name coins timeframe isActive updatedAt')
            .sort({ updatedAt: -1 })
            .lean();
        const ids = strategies.map((s) => String(s._id));

        const botRows = ids.length ? await BotTrade.aggregate([
            { $match: { userId, strategyId: { $in: ids }, status: { $ne: 'open' } } },
            {
                $group: {
                    _id: '$strategyId',
                    trades: { $sum: 1 },
                    wins: { $sum: { $cond: [{ $gt: ['$pnl', 0] }, 1, 0] } },
                    netPnl: { $sum: '$pnl' },
                    lastClosedAt: { $max: '$closedAt' },
                },
            },
        ]) : [];

        const bot = {};
        for (const row of botRows) {
            const trades = Number(row.trades) || 0;
            const wins = Number(row.wins) || 0;
            bot[String(row._id)] = {
                trades,
                wins,
                winRate: trades ? Math.round((wins / trades) * 10000) / 100 : 0,
                netPnl: Math.round((Number(row.netPnl) || 0) * 100) / 100,
                lastClosedAt: row.lastClosedAt || null,
            };
        }

        const runs = ids.length ? await StrategyBacktest.find({
            userId, strategyId: { $in: ids }, status: 'complete',
        })
            .sort({ createdAt: -1 })
            .select('strategyId stats symbol timeframe dateFrom dateTo createdAt completedAt')
            .lean() : [];

        const backtest = {};
        for (const run of runs) {
            const id = String(run.strategyId);
            if (backtest[id]) continue; // newest completed run only
            const stats = run.stats || {};
            backtest[id] = {
                runId: String(run._id),
                trades: Number(stats.totalTrades) || 0,
                winRate: Number(stats.winRate) || 0,
                netPnl: Number(stats.netPnl) || 0,
                returnPct: Number(stats.returnPct) || 0,
                maxDrawdownPct: Number(stats.maxDrawdownPct) || 0,
                symbol: run.symbol,
                timeframe: run.timeframe,
                dateFrom: run.dateFrom,
                dateTo: run.dateTo,
                createdAt: run.completedAt || run.createdAt,
            };
        }

        res.json({ ok: true, strategies, bot, backtest });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// GET /api/strategy/bot/status
router.get('/bot/status', (req, res) => {
    res.json({ ok: true, ...bot.getStatus(req.session.userId) });
});

// GET /api/strategy/bot/log — in-memory log (recent, for initial load fallback)
router.get('/bot/log', (req, res) => {
    res.json({ ok: true, logs: bot.getLogs(req.session.userId) });
});

// GET /api/strategy/bot/logs — persistent logs from DB
// (?from=&to=&strategyId=&limit=&levels=trade,signal,warn,error)
router.get('/bot/logs', async (req, res) => {
    try {
        const { from, to, strategyId, limit = '500', levels } = req.query;
        const filter = { userId: req.session.userId };
        if (strategyId) filter.strategyId = strategyId;
        if (levels) {
            const wanted = String(levels).split(',').map((l) => l.trim()).filter(Boolean).slice(0, 10);
            if (wanted.length) filter.level = { $in: wanted };
        }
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

// DELETE /api/strategy/bot/logs — clear all DB logs for this user, or delete
// specific entries with { ids: [...] }. Optionally scoped to strategyId.
router.delete('/bot/logs', async (req, res) => {
    try {
        const { strategyId } = req.query;
        const filter = { userId: req.session.userId };
        if (strategyId) filter.strategyId = strategyId;

        const requestedIds = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
        if (requestedIds.length) {
            const validIds = requestedIds.filter((id) => /^[a-f0-9]{24}$/i.test(id));
            if (!validIds.length) {
                return res.status(400).json({ ok: false, error: 'No valid log ids provided' });
            }
            filter._id = { $in: validIds };
        }

        const result = await BotLog.deleteMany(filter);
        res.json({ ok: true, deleted: result.deletedCount });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// GET /api/strategy/bot/trades — all bot trades for user (all strategies)
router.get('/bot/trades', async (req, res) => {
    try {
        // Heal trades closed by exchange TP/SL while the bot was stopped.
        await bot.reconcileOpenTrades(req.session.userId, { throttleMs: 15000 });
        const trades = await BotTrade.find({ userId: req.session.userId })
            .sort({ openedAt: -1 }).limit(500).lean();
        res.json({ ok: true, trades });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// Normalize the exchange's live position shape (Binance vs Bybit) into one
// record the Bots page can render: mark price, unrealised PnL, ROE, liq price.
function normalizeLivePosition(position, exchange) {
    const side = String(position.side || '').toLowerCase().startsWith('b') ? 'LONG' : 'SHORT';
    const size = Math.abs(Number(position.size) || 0);
    const entryPrice = Number(position.entryPrice ?? position.avgPrice) || 0;
    const markPrice = Number(position.markPrice) || 0;
    const leverage = Number(position.leverage) || 1;
    const unrealisedPnl = Number(position.unrealisedPnl ?? position.unRealizedProfit) || 0;
    const liquidationPrice = Number(position.liquidationPrice ?? position.liqPrice) || 0;
    const margin = leverage > 0 ? (entryPrice * size) / leverage : 0;
    return {
        symbol: position.symbol,
        side,
        size,
        entryPrice,
        markPrice,
        leverage,
        unrealisedPnl,
        liquidationPrice,
        margin,
        roePct: margin > 0 ? (unrealisedPnl / margin) * 100 : null,
        exchange,
    };
}

// GET /api/strategy/bot/positions — live exchange positions for the bot's
// active account. Unlike /bot/trades this includes unrealised PnL.
router.get('/bot/positions', async (req, res) => {
    try {
        const userId = req.session.userId;
        let strategy = null;
        if (req.query.strategyId) {
            strategy = await Strategy.findOne({ _id: req.query.strategyId, userId }).lean();
        }
        if (!strategy) strategy = await Strategy.findOne({ userId, isActive: true }).lean();
        if (!strategy) {
            const openTrade = await BotTrade.findOne({ userId, status: 'open' })
                .sort({ openedAt: -1 }).lean();
            if (openTrade) strategy = await Strategy.findById(openTrade.strategyId).lean();
        }
        if (!strategy) return res.json({ ok: true, positions: [], exchange: null });

        // If the bot stopped before its exchange TP/SL filled, the trade is
        // still marked open locally. Reconcile before returning positions.
        await bot.reconcileOpenTrades(userId, { throttleMs: 15000 });

        const exchange = 'binance';
        const store = await bot.getExecutionStore(userId, exchange, strategy.exchangeAccount);
        if (!store) return res.json({ ok: true, positions: [], exchange, alertOnly: true });

        let positions = [];
        let liveError = '';
        try {
            positions = await bot.getExchangePositions(store);
        } catch (error) {
            liveError = error.message;
        }
        res.json({
            ok: true,
            exchange,
            strategyId: String(strategy._id),
            positions: positions.map((position) => normalizeLivePosition(position, exchange)),
            liveError,
            updatedAt: Date.now(),
        });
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

// A strategy's rules must arrive as a plain object; anything else used to be
// stored verbatim and then crashed the builder when it was opened again.
function blocksProblem(blocks) {
    if (blocks === undefined || blocks === null) return null;
    if (typeof blocks !== 'object' || Array.isArray(blocks)) return 'Strategy rules are not valid. Reload the builder and try again.';
    for (const key of ['filters', 'ifBlocks', 'exitConditions']) {
        const value = blocks[key];
        if (value !== undefined && value !== null && !Array.isArray(value)) {
            return 'Strategy rules are not valid. Reload the builder and try again.';
        }
    }
    return null;
}

// POST /api/strategy — create new
router.post('/', async (req, res) => {
    try {
        const { name, blocks, pineScript, coins, timeframe, extraTimeframes, scanInterval, maxTradesPerDay, dailyDrawdownLimit, maxDrawdownLimit, maxConcurrentPositions, exchange, exchangeAccount } = req.body;
        const problem = blocksProblem(blocks);
        if (problem) return res.status(400).json({ ok: false, error: problem });
        const primaryTimeframe = normalizeTimeframe(timeframe);
        const account = normalizeExchangeAccount(exchangeAccount);
        const primaryExchange = 'binance';
        const s = await Strategy.create({
            userId: req.session.userId,
            name: String(name || '').trim().slice(0, 120) || 'My Strategy',
            blocks: blocks || { filters: [], conditions: [], actions: [] },
            pineScript: pineScript || '',
            coins: coins || [],
            timeframe: primaryTimeframe,
            extraTimeframes: normalizeExtraTimeframes(primaryTimeframe, extraTimeframes),
            scanInterval: normalizeScanInterval(scanInterval),
            maxTradesPerDay: normalizeMaxTrades(maxTradesPerDay, 3),
            // Bug fix (Strategy Builder React migration): dailyDrawdownLimit was accepted by
            // PUT (which $sets the raw body) but silently dropped on create, so new strategies
            // always fell back to the schema default of 50 regardless of what the UI sent.
            // `|| 50` also turned an explicit 0 (guardrail off) into 50, so 0 is kept as 0.
            dailyDrawdownLimit: Number.isFinite(Number(dailyDrawdownLimit)) ? Number(dailyDrawdownLimit) : 50,
            maxDrawdownLimit: Math.max(0, Number(maxDrawdownLimit) || 0),
            maxConcurrentPositions: normalizeMaxConcurrentPositions(maxConcurrentPositions, 1),
            exchange: primaryExchange,
            exchangeAccount: account,
        });
        res.json({ ok: true, strategy: s });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// POST /api/strategy/close-trade/:tradeId — manually close an open position
router.post('/close-trade/:tradeId', async (req, res) => {
    try {
        const updated = await bot.closeTradeManually(req.session.userId, req.params.tradeId);
        res.json({ ok: true, trade: updated, alreadyClosed: Boolean(updated?.conditionsMet?.alreadyClosed) });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// PUT /api/strategy/:id — update
router.put('/:id', async (req, res) => {
    try {
        // Never let a client change ownership or activation through a plain
        // update. Activation is controlled by /activate and /stop.
        const allowedFields = [
            'name', 'blocks', 'pineScript', 'coins', 'timeframe', 'extraTimeframes',
            'scanInterval', 'maxTradesPerDay', 'dailyDrawdownLimit', 'maxDrawdownLimit',
            'maxConcurrentPositions', 'tradingHoursFrom', 'tradingHoursTo', 'exchange',
            'exchangeAccount',
        ];
        const update = {};
        for (const field of allowedFields) {
            if (req.body[field] !== undefined) update[field] = req.body[field];
        }
        const problem = blocksProblem(update.blocks);
        if (problem) return res.status(400).json({ ok: false, error: problem });
        if (update.name !== undefined) update.name = String(update.name || '').trim().slice(0, 120) || 'My Strategy';
        if (update.exchange !== undefined) {
            update.exchange = 'binance';
        }
        if (update.exchangeAccount !== undefined) {
            const account = normalizeExchangeAccount(update.exchangeAccount);
            update.exchangeAccount = account;
            // The account is the source of truth for routing, so keep the
            // strategy's exchange in sync with the account prefix.
            if (account) update.exchange = exchangeFromAccount(account);
        }
        if (update.maxDrawdownLimit !== undefined) {
            update.maxDrawdownLimit = Math.max(0, Number(update.maxDrawdownLimit) || 0);
        }
        if (update.maxConcurrentPositions !== undefined) {
            update.maxConcurrentPositions = normalizeMaxConcurrentPositions(update.maxConcurrentPositions, 1);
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
        if (update.maxTradesPerDay !== undefined) {
            update.maxTradesPerDay = normalizeMaxTrades(update.maxTradesPerDay, 3);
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
        // Starting a stopped bot is a new deployment and gets a fresh max-DD
        // budget. Restarting a running bot to apply settings keeps the run.
        const result = await bot.startBot(req.session.userId, req.params.id, {
            resetDrawdown: !s.isActive,
        });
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

// POST /api/strategy/:id/pause — hold new scans without closing the bot
router.post('/:id/pause', async (req, res) => {
    try {
        const s = await Strategy.findOne({ _id: req.params.id, userId: req.session.userId }).lean();
        if (!s) return res.status(404).json({ ok: false, error: 'Not found' });
        const result = await bot.pauseBot(req.session.userId);
        res.status(result.ok === false ? 400 : 200).json(result);
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// POST /api/strategy/:id/resume — resume a paused bot
router.post('/:id/resume', async (req, res) => {
    try {
        const s = await Strategy.findOne({ _id: req.params.id, userId: req.session.userId }).lean();
        if (!s) return res.status(404).json({ ok: false, error: 'Not found' });
        const result = await bot.resumeBot(req.session.userId);
        res.status(result.ok === false ? 400 : 200).json(result);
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
