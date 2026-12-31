'use strict';

const express    = require('express');
const router     = express.Router();
const bot        = require('./strategyBot');
const instruments = require('./instruments');
const blockRegistry = require('./utils/blockRegistry');
const { Strategy, BotTrade, BotLog, StrategyBacktest, CustomIndicator } = require('./models');
const { getOandaStore } = require('./utils/oandaStore');

const VALID_TIMEFRAMES = new Set(['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '1d']);
const FX_TIMEFRAMES = new Set(['1m', '5m', '15m', '30m', '1h', '2h', '4h', '1d']);

// Malformed ids must read as "not found", never as a Mongoose CastError 500.
const OBJECT_ID_RE = /^[a-f\d]{24}$/i;
const isObjectId = (value) => OBJECT_ID_RE.test(String(value || ''));
const notFound = (res) => res.status(404).json({ ok: false, error: 'Not found' });

function normalizeTfForAsset(value, assetClass = 'crypto', fallback = '5m') {
    const tf = String(value || '').toLowerCase();
    if (assetClass === 'forex') return FX_TIMEFRAMES.has(tf) ? tf : '15m';
    return VALID_TIMEFRAMES.has(tf) ? tf : fallback;
}

function normalizeCoins(coins, assetClass = 'crypto') {
    const list = Array.isArray(coins) ? coins : [];
    if (assetClass !== 'forex') return list.map((c) => String(c || '').trim().toUpperCase()).filter(Boolean);
    return [...new Set(list.map((c) => instruments.normalizeForexSymbol(c)).filter(Boolean))];
}

// BOT-27: an unknown or cross-venue account is REJECTED (thrown) instead of
// being silently cleared. Clearing it used to fall back to legacy env-based
// routing, which could send orders to a different (live) account than the one
// the user picked. An empty value still means "no explicit account" (legacy).
function normalizeTradingAccount(value, assetClass = 'crypto') {
    const raw = String(value ?? '').trim().toLowerCase();
    if (!raw) return '';
    // BOT-48: explicit alert-only. Stored as-is so execution routing can tell
    // "user chose no orders" apart from legacy empty (which defaults to the
    // connected live account).
    if (raw === 'alert-only' || raw === 'alert') return 'alert-only';
    // The Scanr demo account can execute both crypto and forex strategies.
    if (raw === 'demo:paper' || raw === 'demo') return 'demo:paper';
    const parts = raw.split(':');
    const [venue, env] = parts;
    if (parts.length > 2) {
        throw new Error(`Unknown trading account "${raw}".`);
    }
    if (assetClass === 'forex') {
        // OANDA Practice was removed: only live OANDA accounts remain.
        if (venue !== 'oanda') {
            throw new Error(`Trading account "${raw}" does not match a forex strategy. Use "oanda:live" or "demo:paper".`);
        }
        if (env && env !== 'live') {
            throw new Error(`Trading account "${raw}" is not available. OANDA Practice was removed — use "oanda:live" or "demo:paper".`);
        }
        return 'oanda:live';
    }
    return normalizeExchangeAccount(raw);
}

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

// BOT-33: 0 = guard off; negative/NaN are rejected instead of silently disabling or defaulting.
function normalizeRiskDrawdown(value, fallback, label) {
    if (value === undefined || value === null || value === '') return fallback;
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0) throw new Error(`${label} must be 0 (off) or a positive number; negative values are not allowed.`);
    return n;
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

// Connected-account id used by the bot. Scanr trades on Binance Live or the
// per-user Scanr demo account: "binance:mainnet" or "demo:paper". BOT-27:
// anything else (including the removed Binance testnet/demo id or another
// venue) throws so a typo or cross-venue pick can never silently route orders
// to the wrong account by clearing the field.
function normalizeExchangeAccount(value) {
    const raw = String(value ?? '').trim().toLowerCase();
    if (!raw) return '';
    if (raw === 'demo:paper' || raw === 'demo') return 'demo:paper';
    const parts = raw.split(':');
    const [exchange, env] = parts;
    if (parts.length > 2) throw new Error(`Unknown trading account "${raw}". Use "binance:mainnet" or "demo:paper".`);
    if (exchange !== 'binance') {
        throw new Error(`Trading account "${raw}" does not match a crypto strategy. Use "binance:mainnet" or "demo:paper".`);
    }
    if (env === 'testnet' || env === 'demo') {
        throw new Error(`Trading account "${raw}" is not available. Binance testnet/demo was removed — use "binance:mainnet" or "demo:paper".`);
    }
    if (env && env !== 'mainnet' && env !== 'live') {
        throw new Error(`Unknown trading account "${raw}". Use "binance:mainnet" or "demo:paper".`);
    }
    return 'binance:mainnet';
}

function exchangeFromAccount(account, fallback = 'binance') {
    if (String(account || '').startsWith('demo:')) return 'demo';
    return fallback === 'oanda' || fallback === 'binance' ? fallback : 'binance';
}

// GET /api/strategy — all strategies for user
router.get('/', async (req, res) => {
    try {
        const list = await Strategy.find({ userId: req.session.userId, archived: { $ne: true } }).sort({ updatedAt: -1 }).lean();
        res.json({ ok: true, strategies: list });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// Note: specific named routes must come before /:id
// GET /api/strategy/performance — per-strategy bot results and latest backtest
router.get('/performance', async (req, res) => {
    try {
        const userId = req.session.userId;
        const strategies = await Strategy.find({ userId, archived: { $ne: true } })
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
        const { from, to, strategyId, assetClass, limit = '500', levels } = req.query;
        const filter = { userId: req.session.userId };
        if (strategyId) filter.strategyId = strategyId;
        else if (assetClass === 'crypto' || assetClass === 'forex') {
            // Bot activity belongs to the mode of the strategy that produced it,
            // so the Bots page for one market mode never shows the other's logs.
            const ids = await Strategy.find({ userId: req.session.userId, assetClass, archived: { $ne: true } }).distinct('_id');
            filter.strategyId = { $in: ids.map(String) };
        }
        if (levels) {
            const wanted = String(levels).split(',').map((l) => l.trim()).filter(Boolean).slice(0, 10);
            if (wanted.length) filter.level = { $in: wanted };
        }
        if (from || to) {
            const fromDate = from ? new Date(from) : null;
            const toDate = to ? new Date(to) : null;
            if ((fromDate && Number.isNaN(fromDate.getTime())) || (toDate && Number.isNaN(toDate.getTime()))) {
                return res.status(400).json({ ok: false, error: 'Invalid date filter (use ISO dates for "from" and "to").' });
            }
            filter.timestamp = {};
            if (fromDate) filter.timestamp.$gte = fromDate;
            if (toDate)   filter.timestamp.$lte = toDate;
        }
        const safeLimit = Math.max(1, Math.min(parseInt(limit, 10) || 500, 2000));
        const logs = await BotLog.find(filter)
            .sort({ timestamp: -1 })
            .limit(safeLimit)
            .lean();
        logs.reverse(); // oldest first for display
        res.json({ ok: true, logs, total: logs.length });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// DELETE /api/strategy/bot/logs — clear all DB logs for this user, or delete
// specific entries with { ids: [...] }. Optionally scoped to strategyId.
router.delete('/bot/logs', async (req, res) => {
    try {
        const { strategyId, assetClass } = req.query;
        const filter = { userId: req.session.userId };
        if (strategyId) filter.strategyId = strategyId;
        else if (assetClass === 'crypto' || assetClass === 'forex') {
            const ids = await Strategy.find({ userId: req.session.userId, assetClass, archived: { $ne: true } }).distinct('_id');
            filter.strategyId = { $in: ids.map(String) };
        }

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
    const margin = Number(position.marginUsed) > 0
        ? Number(position.marginUsed)
        : (exchange === 'oanda' ? Number(position.marginUsed) || 0 : (leverage > 0 ? (entryPrice * size) / leverage : 0));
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
            if (!isObjectId(req.query.strategyId)) return res.status(404).json({ ok: false, error: 'Strategy not found.' });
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

        const exchange = (strategy.assetClass === 'forex' || strategy.venue === 'oanda' || strategy.exchange === 'oanda') ? 'oanda' : 'binance';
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
            exchange: store.demo ? 'demo' : exchange,
            strategyId: String(strategy._id),
            positions: positions.map((position) => normalizeLivePosition(position, store.demo ? 'demo' : exchange)),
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

// STRAT-15: resolve custom-indicator references against the owner's saved
// indicators; missing/zone-output references are save errors, not silent
// never-firing conditions.
async function customBlockErrors(userId, blocks) {
    const custom = blockRegistry.collectCustomBlocks(blocks);
    if (!custom.length) return [];
    const ids = [...new Set(custom.map((b) => String(b.type).slice('CUSTOM:'.length)).filter((id) => isObjectId(id)))];
    const docs = ids.length
        ? await CustomIndicator.find({ userId, _id: { $in: ids } }).select('_id name steps').lean()
        : [];
    return blockRegistry.validateCustomBlocks(blocks, new Map(docs.map((d) => [String(d._id), d])));
}

// POST /api/strategy — create new
router.post('/', async (req, res) => {
    try {
        const { name, blocks, pineScript, coins, timeframe, extraTimeframes, scanInterval, maxTradesPerDay, dailyDrawdownLimit, maxDrawdownLimit, maxConcurrentPositions, exchange, exchangeAccount, assetClass, venue } = req.body;
        const problem = blocksProblem(blocks);
        if (problem) return res.status(400).json({ ok: false, error: problem });
        const cls = assetClass === 'forex' || venue === 'oanda' ? 'forex' : 'crypto';
        const primaryTimeframe = normalizeTfForAsset(timeframe, cls, '5m');
        let account;
        try { account = normalizeTradingAccount(exchangeAccount, cls); }
        catch (e) { return res.status(400).json({ ok: false, error: e.message }); }
        const primaryVenue = cls === 'forex' ? 'oanda' : 'binance';
        let dailyDd; let maxDd;
        try {
            dailyDd = normalizeRiskDrawdown(dailyDrawdownLimit, 50, 'Daily drawdown limit');
            maxDd = normalizeRiskDrawdown(maxDrawdownLimit, 0, 'Max drawdown limit');
        } catch (e) { return res.status(400).json({ ok: false, error: e.message }); }
        // BOT-26 / STRAT-04: full server-side validation against the block registry —
        // unknown blocks, invalid params, a missing entry action, a leveraged/forex entry
        // without a stop, and empty/unknown/mismatched symbols are rejected with
        // field-level errors before anything is saved (no silent coin defaults).
        const coinsList = normalizeCoins(coins, cls);
        const blockErrors = [
            ...blockRegistry.validateBlocks(blocks, { cls }).errors,
            ...(await customBlockErrors(req.session.userId, blocks)),
        ];
        const coinErrors = await blockRegistry.validateCoins(coinsList, cls);
        const editErrors = [...blockErrors, ...coinErrors];
        if (editErrors.length) {
            return res.status(400).json({ ok: false, error: editErrors.map((e) => e.message).join(' '), errors: editErrors });
        }
        const s = await Strategy.create({
            userId: req.session.userId,
            name: String(name || '').trim().slice(0, 120) || 'My Strategy',
            blocks,
            pineScript: pineScript || '',
            coins: coinsList,
            timeframe: primaryTimeframe,
            extraTimeframes: normalizeExtraTimeframes(primaryTimeframe, (extraTimeframes || []).filter((tf) => cls !== 'forex' || FX_TIMEFRAMES.has(String(tf).toLowerCase()))),
            scanInterval: normalizeScanInterval(scanInterval),
            maxTradesPerDay: normalizeMaxTrades(maxTradesPerDay, 3),
            // Bug fix (Strategy Builder React migration): dailyDrawdownLimit was accepted by
            // PUT (which $sets the raw body) but silently dropped on create, so new strategies
            // always fell back to the schema default of 50 regardless of what the UI sent.
            // `|| 50` also turned an explicit 0 (guardrail off) into 50, so 0 is kept as 0.
            dailyDrawdownLimit: dailyDd,
            maxDrawdownLimit: maxDd,
            maxConcurrentPositions: normalizeMaxConcurrentPositions(maxConcurrentPositions, 1),
            exchange: primaryVenue,
            venue: primaryVenue,
            assetClass: cls,
            exchangeAccount: account,
        });
        res.json({ ok: true, strategy: s });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// POST /api/strategy/close-trade/:tradeId — manually close an open position
router.post('/close-trade/:tradeId', async (req, res) => {
    try {
        if (!isObjectId(req.params.tradeId)) return res.status(404).json({ ok: false, error: 'Trade not found' });
        const updated = await bot.closeTradeManually(req.session.userId, req.params.tradeId, { markOnly: req.body?.markOnly === true });
        res.json({ ok: true, trade: updated, alreadyClosed: Boolean(updated?.conditionsMet?.alreadyClosed) });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// PUT /api/strategy/:id — update
router.put('/:id', async (req, res) => {
    if (!isObjectId(req.params.id)) return notFound(res);
    try {
        // Never let a client change ownership or activation through a plain
        // update. Activation is controlled by /activate and /stop.
        const allowedFields = [
            'name', 'blocks', 'pineScript', 'coins', 'timeframe', 'extraTimeframes',
            'scanInterval', 'maxTradesPerDay', 'dailyDrawdownLimit', 'maxDrawdownLimit',
            'maxConcurrentPositions', 'tradingHoursFrom', 'tradingHoursTo', 'exchange',
            'exchangeAccount',
        ];
        const existing = await Strategy.findOne({ _id: req.params.id, userId: req.session.userId, archived: { $ne: true } }).lean();
        if (!existing) return res.status(404).json({ ok: false, error: 'Not found' });
        const assetClass = existing.assetClass === 'forex' || existing.venue === 'oanda' || existing.exchange === 'oanda' ? 'forex' : 'crypto';
        const update = {};
        for (const field of allowedFields) {
            if (req.body[field] !== undefined) update[field] = req.body[field];
        }
        const problem = blocksProblem(update.blocks);
        if (problem) return res.status(400).json({ ok: false, error: problem });
        if (update.name !== undefined) update.name = String(update.name || '').trim().slice(0, 120) || 'My Strategy';
        if (update.coins !== undefined) update.coins = normalizeCoins(update.coins, assetClass);
        // BOT-26 / STRAT-04: edited rules / symbols go through the same registry validation.
        const ruleErrors = [];
        if (update.blocks !== undefined) {
            ruleErrors.push(...blockRegistry.validateBlocks(update.blocks, { cls: assetClass }).errors);
            ruleErrors.push(...(await customBlockErrors(req.session.userId, update.blocks)));
        }
        if (update.coins !== undefined) ruleErrors.push(...await blockRegistry.validateCoins(update.coins, assetClass));
        if (ruleErrors.length) {
            return res.status(400).json({ ok: false, error: ruleErrors.map((e) => e.message).join(' '), errors: ruleErrors });
        }
        if (update.exchange !== undefined || update.exchangeAccount !== undefined) {
            const rawAccount = update.exchangeAccount !== undefined ? update.exchangeAccount : existing.exchangeAccount;
            let account;
            try { account = normalizeTradingAccount(rawAccount, assetClass); }
            catch (e) { return res.status(400).json({ ok: false, error: e.message }); }
            if (update.exchangeAccount !== undefined) update.exchangeAccount = account;
            // The account is the source of truth for routing, so keep the
            // strategy's exchange/venue in sync with the account prefix.
            if (account) {
                update.venue = assetClass === 'forex' ? 'oanda' : 'binance';
                update.exchange = update.venue;
            } else if (update.exchange !== undefined) {
                update.venue = assetClass === 'forex' ? 'oanda' : 'binance';
                update.exchange = update.venue;
            }
        }
        try {
            if (update.dailyDrawdownLimit !== undefined) {
                update.dailyDrawdownLimit = normalizeRiskDrawdown(update.dailyDrawdownLimit, 50, 'Daily drawdown limit');
            }
            if (update.maxDrawdownLimit !== undefined) {
                update.maxDrawdownLimit = normalizeRiskDrawdown(update.maxDrawdownLimit, 0, 'Max drawdown limit');
            }
        } catch (e) { return res.status(400).json({ ok: false, error: e.message }); }
        if (update.maxConcurrentPositions !== undefined) {
            update.maxConcurrentPositions = normalizeMaxConcurrentPositions(update.maxConcurrentPositions, 1);
        }
        if (update.timeframe !== undefined) {
            update.timeframe = normalizeTfForAsset(update.timeframe, assetClass, '5m');
        }
        if (update.extraTimeframes !== undefined) {
            update.extraTimeframes = normalizeExtraTimeframes(
                update.timeframe || existing.timeframe || '5m',
                (update.extraTimeframes || []).filter((tf) => assetClass !== 'forex' || FX_TIMEFRAMES.has(String(tf).toLowerCase())),
            );
        }
        if (update.scanInterval !== undefined) {
            update.scanInterval = normalizeScanInterval(update.scanInterval);
        }
        if (update.maxTradesPerDay !== undefined) {
            update.maxTradesPerDay = normalizeMaxTrades(update.maxTradesPerDay, 3);
        }

        // BOT-15: never change the execution identity or drop a symbol under an
        // open position. Exits, reconciliation and manual close all resolve the
        // account / market from the strategy, so switching them mid-trade would
        // reconcile the position against the wrong venue. Ordinary edits remain
        // allowed; they apply atomically on the next scan with a version bump.
        const accountAfter = update.exchangeAccount !== undefined
            ? String(update.exchangeAccount || '')
            : String(existing.exchangeAccount || '');
        const accountChanging = update.exchangeAccount !== undefined
            && accountAfter.toLowerCase() !== String(existing.exchangeAccount || '').toLowerCase();
        const nextCoins = update.coins !== undefined ? new Set((update.coins || []).map((c) => String(c).toUpperCase())) : null;
        const removedCoins = nextCoins
            ? (existing.coins || []).map((c) => String(c).toUpperCase()).filter((c) => !nextCoins.has(c))
            : [];
        if (accountChanging || removedCoins.length) {
            const openTrades = await BotTrade.find({
                userId: req.session.userId, strategyId: String(existing._id), status: 'open',
            }).select('symbol').lean().catch(() => []);
            if (openTrades.length) {
                if (accountChanging) {
                    return res.status(409).json({
                        ok: false,
                        error: 'This strategy has an open position. Stop the bot and close the position before changing its trading account or venue.',
                    });
                }
                const openSymbols = new Set(openTrades.map((t) => String(t.symbol || '').toUpperCase()));
                const blocked = removedCoins.filter((c) => openSymbols.has(c));
                if (blocked.length) {
                    return res.status(409).json({
                        ok: false,
                        error: `Cannot remove ${blocked.join(', ')} while a position is open. Close the position first.`,
                    });
                }
            }
        }

        // AI-15 residual: AI builds send expectedConfigVersion; the update
        // is then atomic on that version and refuses to overwrite a running
        // bot without explicit confirmation. Builder saves (no expected
        // version) keep BOT-15 behaviour.
        const expectedVersion = req.body?.expectedConfigVersion;
        if (expectedVersion !== undefined && existing.isActive && update.blocks !== undefined
            && req.body?.confirmActiveBot !== true) {
            return res.status(409).json({ ok: false, code: 'ACTIVE_BOT', error: 'This strategy bot is running. Confirm overwriting its rules, or pause it first.' });
        }
        const filter = { _id: req.params.id, userId: req.session.userId };
        if (expectedVersion !== undefined) filter.configVersion = Number(expectedVersion) || 0;
        const s = await Strategy.findOneAndUpdate(
            filter,
            { $set: update, $inc: { configVersion: 1 } },
            { new: true, runValidators: true }
        );
        if (!s) {
            if (expectedVersion !== undefined) {
                return res.status(409).json({ ok: false, code: 'VERSION_CONFLICT', error: 'This strategy changed since the proposal was drafted. Refresh and re-draft before building.' });
            }
            return res.status(404).json({ ok: false, error: 'Not found' });
        }
        const changedFields = Object.keys(update).sort().join(', ') || 'no fields';
        BotLog.create({
            userId: req.session.userId,
            strategyId: String(s._id),
            level: 'info',
            message: `Strategy settings updated — v${Number(s.configVersion) || 1} (${changedFields})${existing.isActive ? ' — applied on next scan' : ''}`,
        }).catch(() => {});
        res.json({ ok: true, strategy: s });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// DELETE /api/strategy/:id
router.delete('/:id', async (req, res) => {
    if (!isObjectId(req.params.id)) return notFound(res);
    try {
        const userId = req.session.userId;
        const s = await Strategy.findOne({ _id: req.params.id, userId }).lean();
        if (!s || s.archived) return res.status(404).json({ ok: false, error: 'Not found' });
        if (s.isActive) return res.status(400).json({ ok: false, error: 'Stop the bot first before deleting this strategy' });
        // BOT-14: never orphan an open position or erase trade history. Blocked while
        // any BotTrade is still open; otherwise archive the strategy and keep trades/logs.
        const openTrade = await BotTrade.exists({ userId, strategyId: String(s._id), status: 'open' });
        if (openTrade) return res.status(409).json({ ok: false, error: 'This strategy still has an open position. Close it before removing the strategy.' });
        await Strategy.updateOne({ _id: s._id }, { $set: { archived: true, archivedAt: new Date(), isActive: false, isPaused: false } });
        res.json({ ok: true, archived: true });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// POST /api/strategy/:id/activate — start bot
router.post('/:id/activate', async (req, res) => {
    if (!isObjectId(req.params.id)) return notFound(res);
    try {
        const s = await Strategy.findOne({ _id: req.params.id, userId: req.session.userId }).lean();
        if (!s) return res.status(404).json({ ok: false, error: 'Not found' });
        const isDemoAccount = String(s.exchangeAccount || '').toLowerCase().startsWith('demo:');
        if (!isDemoAccount && (s.assetClass === 'forex' || s.venue === 'oanda' || s.exchange === 'oanda')) {
            const store = await getOandaStore(req.session.userId);
            if (!store) return res.status(400).json({ ok: false, error: 'Connect OANDA Live in Settings → Integrations before deploying a forex bot.' });
        }
        if (isDemoAccount) {
            const { DemoAccount } = require('./models');
            const exists = await DemoAccount.exists({ userId: req.session.userId }).catch(() => null);
            if (!exists) return res.status(400).json({ ok: false, error: 'Create the Scanr demo account in Settings before deploying this bot.' });
        }
        // Starting a stopped bot is a new deployment and gets a fresh max-DD
        // budget. Restarting a running bot to apply settings keeps the run.
        const result = await bot.startBot(req.session.userId, req.params.id, {
            resetDrawdown: !s.isActive,
        });
        // BOT-12: concurrent start is an explicit 409 conflict, never a silent ok.
        if (result && result.ok === false) return res.status(result.code || 409).json(result);
        res.json(result);
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// POST /api/strategy/:id/stop — stop bot
router.post('/:id/stop', async (req, res) => {
    if (!isObjectId(req.params.id)) return notFound(res);
    try {
        const s = await Strategy.findOne({ _id: req.params.id, userId: req.session.userId }).lean();
        if (!s || s.archived) return res.status(404).json({ ok: false, error: 'Not found' });
        const result = await bot.stopBot(req.session.userId, req.params.id);
        res.status(result?.conflict ? 409 : (result?.ok === false ? 400 : 200)).json(result);
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// POST /api/strategy/:id/pause — hold new scans without closing the bot
router.post('/:id/pause', async (req, res) => {
    if (!isObjectId(req.params.id)) return notFound(res);
    try {
        const s = await Strategy.findOne({ _id: req.params.id, userId: req.session.userId }).lean();
        if (!s) return res.status(404).json({ ok: false, error: 'Not found' });
        const result = await bot.pauseBot(req.session.userId, req.params.id);
        res.status(result?.conflict ? 409 : (result.ok === false ? 400 : 200)).json(result);
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// POST /api/strategy/:id/resume — resume a paused bot
router.post('/:id/resume', async (req, res) => {
    if (!isObjectId(req.params.id)) return notFound(res);
    try {
        const s = await Strategy.findOne({ _id: req.params.id, userId: req.session.userId }).lean();
        if (!s) return res.status(404).json({ ok: false, error: 'Not found' });
        const result = await bot.resumeBot(req.session.userId, req.params.id);
        res.status(result?.conflict ? 409 : (result.ok === false ? 400 : 200)).json(result);
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// GET /api/strategy/:id/trades — bot trade history
router.get('/:id/trades', async (req, res) => {
    if (!isObjectId(req.params.id)) return notFound(res);
    try {
        const trades = await BotTrade.find({
            userId: req.session.userId,
            strategyId: req.params.id,
        }).sort({ openedAt: -1 }).limit(200).lean();
        res.json({ ok: true, trades });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

module.exports = router;
