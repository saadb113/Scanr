'use strict';

// Mirrors strategy-bot trades (BotTrade) into the journal.
//
// One journal entry per bot trade (source: 'bot', keyed by botTradeId). Any
// still-open bot trade is picked up the same pass it is opened, closed bot
// trades are re-checked for 14 days (so a brief backend outage still catches
// up, and recent history is backfilled once), and each entry gets the bot's
// real entry/exit/SL/TP/PnL and the exchange's candles around entry and exit,
// so the journal page draws entry and exit chart screenshots exactly as it
// does for terminal trades.

const { BotTrade, JournalTrade, JournalDismissal, Strategy, BinanceStore, BybitStore, DcaBot, DcaDeal, GridBot, GridFill } = require('./models');
const charts = require('./journal_charts');
const journalSync = require('./journal_sync');

// DCA deal closures and Grid fill cycles are mirrored into the same Journal
// (source: 'bot') as strategy-bot trades, one entry per closed deal / cycle.
async function syncDerivedBotJournal(userId) {
    let created = 0; let updated = 0;
    const since = new Date(Date.now() - WINDOW_MS);
    const isFx = (sym) => /^[A-Z]{3}_[A-Z]{3}$/.test(String(sym || '').toUpperCase());
    // DCA-24: upsert WITH correction propagation — a re-sync updates PnL,
    // fees, exit, venue/leverage/timeframe and notes when the source deal
    // was corrected, instead of insert-only freezing the first version.
    // Perf: preload dismissals + existing derived entries once per pass
    // (2 queries) instead of 2 queries per deal/fill. Heavy chart/screenshot
    // fields are excluded; created docs still come from the atomic upsert.
    let dismissedSet = null;
    let existingByRef = null;
    let preloadFailed = false;
    const preloadDerived = async () => {
        if (dismissedSet || preloadFailed) return;
        try {
            const [dismissals, existing] = await Promise.all([
                JournalDismissal.find({ userId, kind: 'bot' }).select('refId').lean(),
                JournalTrade.find({ userId, botTradeId: { $regex: '^(dca|grid):' } })
                    .select('-entryChart -exitChart -screenshots').lean(),
            ]);
            dismissedSet = new Set(dismissals.map((d) => String(d.refId)));
            existingByRef = new Map(existing.map((d) => [String(d.botTradeId), d]));
        } catch (_) {
            // Never guess from a failed preload (a dismissed entry must not
            // be recreated): fall back to the original per-entry queries.
            preloadFailed = true;
            dismissedSet = new Set();
            existingByRef = new Map();
        }
    };
    const upsertEntry = async (botTradeId, fields) => {
        await preloadDerived();
        if (preloadFailed) {
            const dismissed = await JournalDismissal.exists({ userId, kind: 'bot', refId: botTradeId }).catch(() => null);
            if (dismissed) return false;
        } else if (dismissedSet.has(String(botTradeId))) return false;
        let doc = preloadFailed
            ? await JournalTrade.findOne({ userId, botTradeId })
            : (existingByRef.get(String(botTradeId)) || null);
        if (doc) {
            const patch = {};
            for (const [k, v] of Object.entries(fields)) {
                const cur = doc[k];
                const same = cur instanceof Date || v instanceof Date
                    ? new Date(cur || 0).getTime() === new Date(v || 0).getTime()
                    : cur === v;
                if (!same) patch[k] = v;
            }
            if (!Object.keys(patch).length) return false;
            Object.assign(doc, patch);
            if (typeof doc.save === 'function') await doc.save();
            else await JournalTrade.updateOne({ userId, botTradeId }, { $set: patch });
            existingByRef.set(String(botTradeId), doc);
            return 'updated';
        }
        try {
            doc = await JournalTrade.findOneAndUpdate(
                { userId, botTradeId },
                { $setOnInsert: { userId, source: 'bot', botTradeId, ...fields } },
                { new: true, upsert: true, setDefaultsOnInsert: true },
            );
        } catch (error) {
            if (error.code !== 11000) throw error;
            doc = await JournalTrade.findOne({ userId, botTradeId });
        }
        if (!doc) return false;
        existingByRef.set(String(botTradeId), doc.toObject ? doc.toObject() : doc);
        try { await charts.ensureChart(doc, 'entry'); } catch (_) {}
        if (fields.exitPrice) { try { await charts.ensureChart(doc, 'exit'); } catch (_) {} }
        return 'created';
    };

    // ── DCA closed deals ────────────────────────────────────────────────────
    // DCA-24: no 14-day cliff and no oldest-300 starvation — page through
    // ALL closed deals by (closedAt,_id) cursor. Cancelled deals that had
    // real fills are journalled too; snapshot fields on the deal (venue,
    // account, leverage, timeframe, bot name) win over the current bot, so
    // deleting/editing the bot never relabels history.
    try {
        let cursor = null;
        for (let page = 0; page < 100; page += 1) {
            const query = { userId, status: { $in: ['completed', 'cancelled'] } };
            if (cursor) {
                query.$or = [
                    { closedAt: { $gt: cursor.closedAt } },
                    { closedAt: cursor.closedAt, _id: { $gt: cursor.id } },
                ];
            }
            const deals = await DcaDeal.find(query).sort({ closedAt: 1, _id: 1 }).limit(300).lean();
            if (!deals.length) break;
            const last = deals[deals.length - 1];
            cursor = { closedAt: last.closedAt || new Date(0), id: last._id };
            const botIds = [...new Set(deals.map((d) => String(d.dcaBotId)))];
            const bots = await DcaBot.find({ _id: { $in: botIds } }).select('name venue leverage exchangeAccount entryTimeframe').lean().catch(() => []);
            const botMap = new Map(bots.map((b) => [String(b._id), b]));
            for (const deal of deals) {
                try {
                    const everFilled = Number(deal.baseOrderQty) > 0 || (deal.safetyOrders || []).length > 0 || Number(deal.closedQty) > 0;
                    if (deal.status === 'cancelled' && !everFilled) continue;
                    const bot = botMap.get(String(deal.dcaBotId));
                    const fx = isFx(deal.symbol);
                    const account = String(deal.exchangeAccount || bot?.exchangeAccount || '');
                    const dcaVenue = account.startsWith('demo') ? 'demo' : 'live';
                    const side = deal.direction === 'short' ? 'SHORT' : 'LONG';
                    const safetyDetail = (deal.safetyOrders || [])
                        .map((x) => `safety ${x.level}: ${x.qty} @ ${x.price}`).join('; ');
                    const made = await upsertEntry(`dca:${deal._id}`, {
                        symbol: String(deal.symbol).toUpperCase(), side,
                        market: fx ? 'forex' : 'futures', assetClass: fx ? 'forex' : 'crypto',
                        accountCurrency: fx ? 'USD' : 'USDT', orderType: 'Market', status: 'closed',
                        exchange: fx ? 'oanda' : 'binance', venue: dcaVenue,
                        timeframe: charts.normalizeTimeframe(deal.entryTimeframe || bot?.entryTimeframe || '5m'),
                        entryPrice: Number(deal.averageEntryPrice) || 0, exitPrice: Number(deal.exitPrice) || 0,
                        quantity: Number(deal.totalQty) || 0,
                        leverage: Math.max(1, Number(deal.leverage) || Number(bot?.leverage) || 1),
                        stopLoss: Number(deal.stopLossPrice) || 0, takeProfit: Number(deal.takeProfitPrice) || 0,
                        openedAt: deal.openedAt || deal.createdAt || new Date(), filledAt: deal.openedAt || deal.createdAt || new Date(),
                        closedAt: deal.closedAt || new Date(), pnl: Number(deal.realizedPnl) || 0,
                        fees: (Number(deal.fees) || 0) + (Number(deal.fundingFees) || 0),
                        closeReason: deal.closeReason || 'TP',
                        setup: `DCA · ${deal.botName || bot?.name || 'DCA Bot'}`,
                        notes: `Auto-journaled DCA deal (${side.toLowerCase()}): base order ${deal.baseOrderQty} @ ${deal.baseOrderPrice}${safetyDetail ? ` + ${safetyDetail}` : ''} → blended average ${Number(deal.averageEntryPrice).toFixed(6)}, closed ${deal.closeReason || 'TP'} @ ${deal.exitPrice}${deal.exitEstimated ? ' (exit estimated from mark — external close)' : ''}. Fees ${Number(deal.fees) || 0}${Number(deal.fundingFees) ? `, funding ${Number(deal.fundingFees)}` : ''}.`,
                        orderId: String(deal.baseOrderId || ''),
                    });
                    if (made === 'created') created += 1;
                    else if (made === 'updated') updated += 1;
                } catch (error) { console.warn(`[journal-bot] dca ${deal.symbol}: ${error.message}`); }
            }
            if (deals.length < 300) break;
        }
    } catch (error) { console.warn(`[journal-bot] dca sync: ${error.message}`); }

    // ── Grid completed cycles ────────────────────────────────────────────────
    try {
        const fills = await GridFill.find({ userId, filledAt: { $gte: since } }).sort({ filledAt: 1 }).limit(500).lean();
        if (fills.length) {
            const botIds = [...new Set(fills.map((f) => String(f.gridBotId)))];
            const bots = await GridBot.find({ _id: { $in: botIds } }).select('name venue leverage symbol exchangeAccount').lean().catch(() => []);
            const botMap = new Map(bots.map((b) => [String(b._id), b]));
            for (const fill of fills) {
                try {
                    const bot = botMap.get(String(fill.gridBotId));
                    const sym = String(fill.symbol || bot?.symbol || '').toUpperCase();
                    const fx = isFx(sym);
                    const gridVenue = String(bot?.exchangeAccount || '').startsWith('demo') ? 'demo' : 'live';
                    const short = fill.side === 'short';
                    const side = short ? 'SHORT' : 'LONG';
                    const made = await upsertEntry(`grid:${fill._id}`, {
                        symbol: sym, side, market: fx ? 'forex' : 'futures', assetClass: fx ? 'forex' : 'crypto',
                        accountCurrency: fx ? 'USD' : 'USDT', orderType: 'Limit', status: 'closed',
                        exchange: fx ? 'oanda' : 'binance', venue: gridVenue, timeframe: '5m',
                        entryPrice: short ? Number(fill.sellPrice) : Number(fill.buyPrice),
                        exitPrice: short ? Number(fill.buyPrice) : Number(fill.sellPrice),
                        quantity: Number(fill.qty) || 0, leverage: Math.max(1, Number(bot?.leverage) || 1),
                        stopLoss: 0, takeProfit: 0,
                        openedAt: fill.filledAt || fill.createdAt || new Date(), filledAt: fill.filledAt || new Date(), closedAt: fill.filledAt || new Date(),
                        pnl: Number(fill.profit) || 0, fees: Number(fill.fees) || 0, closeReason: 'grid',
                        setup: `Grid · ${bot?.name || 'Grid Bot'}`,
                        notes: `Auto-journaled grid cycle: buy @ ${fill.buyPrice} → sell @ ${fill.sellPrice} (${fill.qty}), profit ${fill.profit}.`,
                        orderId: '',
                    });
                    if (made === 'created') created += 1;
                    else if (made === 'updated') updated += 1;
                } catch (error) { console.warn(`[journal-bot] grid ${fill.symbol}: ${error.message}`); }
            }
        }
    } catch (error) { console.warn(`[journal-bot] grid sync: ${error.message}`); }

    return { created, updated };
}

const running = new Set();
let syncingAll = false;
const SYNC_CONCURRENCY = Math.max(1, Math.min(16, Number(process.env.JOURNAL_BOT_SYNC_CONCURRENCY) || 4));
const WINDOW_MS = 14 * 24 * 60 * 60 * 1000;

function venueFor(exchange, strategy, stores) {
    const account = String(strategy?.exchangeAccount || '').toLowerCase();
    // Scanr demo account (demo:paper) records as venue "demo" for every market.
    if (account.startsWith('demo:')) return 'demo';
    if (exchange === 'oanda') {
        if (account.includes('practice')) return 'practice';
        return 'live';
    }
    if (account.includes('testnet')) return 'demo';
    if (account.includes('mainnet') || account.includes('live')) return 'live';
    if (exchange === 'binance') return 'live';
    const by = stores.bybit;
    if (by) return (by.activeEnv || 'mainnet') === 'testnet' ? 'demo' : 'live';
    return 'live';
}

function timeframeFor(trade, strategy) {
    const fromCondition = Array.isArray(trade.conditionsMet?.timeframes) ? trade.conditionsMet.timeframes[0] : '';
    return charts.normalizeTimeframe(fromCondition || strategy?.timeframe || '5m');
}

async function syncUserBotJournal(userId) {
    if (!userId || running.has(userId)) return { created: 0, updated: 0 };
    running.add(userId);
    try {
        const derived = await syncDerivedBotJournal(userId).catch(() => ({ created: 0, updated: 0 }));
        const since = new Date(Date.now() - WINDOW_MS);
        const trades = await BotTrade.find({
            userId,
            $or: [{ status: 'open' }, { $or: [{ openedAt: { $gte: since } }, { createdAt: { $gte: since } }] }],
        }).sort({ openedAt: 1 }).limit(200).lean();
        if (!trades.length) return derived;

        const strategyIds = [...new Set(trades.map((t) => String(t.strategyId)))];
        const strategies = await Strategy.find({ _id: { $in: strategyIds } })
            .select('name timeframe exchange exchangeAccount assetClass venue').lean().catch(() => []);
        const strategyById = new Map(strategies.map((s) => [String(s._id), s]));
        const [bn, by, oa] = await Promise.all([
            BinanceStore.findOne({ userId }).select('testnet connected').lean().catch(() => null),
            BybitStore.findOne({ userId }).select('activeEnv').lean().catch(() => null),
            require('./models').OandaStore.findOne({ userId }).select('practice connected').lean().catch(() => null),
        ]);
        const stores = { binance: bn, bybit: by, oanda: oa };

        let created = 0;
        let updated = 0;

        for (const trade of trades) {
            try {
                const strategy = strategyById.get(String(trade.strategyId));
                const isForexTrade = trade.exchange === 'oanda' || trade.assetClass === 'forex' || strategy?.venue === 'oanda' || strategy?.assetClass === 'forex';
                const exchange = isForexTrade ? 'oanda' : (trade.exchange === 'binance' ? 'binance' : 'bybit');
                const venue = venueFor(exchange, strategy, stores);
                const timeframe = timeframeFor(trade, strategy);
                const closed = trade.status === 'closed';
                const stopLoss = Number(trade.sl) || 0;
                const takeProfit = Number(trade.tp) || 0;
                const exitPrice = Number(trade.exitPrice) || 0;
                const pnl = Number(trade.pnl) || 0;
                const fees = Number(trade.fees) || 0;
                const side = trade.side === 'SHORT' ? 'SHORT' : 'LONG';
                const closeReason = closed
                    ? journalSync.classifyClose({ rawType: '', side, exitPrice, stopLoss, takeProfit })
                    : '';
                const setup = strategy?.name ? `Bot · ${strategy.name}` : 'Strategy bot';
                const conditionText = trade.conditionsMet?.conditions ? `\n\nSignal: ${trade.conditionsMet.conditions}` : '';
                const notes = `Auto-journaled from the strategy bot${closed ? '' : ' (position open)'}.${conditionText}`;

                const botTradeId = String(trade._id);
                let doc = await JournalTrade.findOne({ userId, botTradeId });
                if (!doc) {
                    // The user deleted this entry on purpose — never mirror it
                    // back in on a later pass.
                    const dismissed = await JournalDismissal.exists({ userId, kind: 'bot', refId: botTradeId }).catch(() => null);
                    if (dismissed) continue;
                    // Atomic insert-or-get: even if another sync pass races this
                    // one, exactly one journal entry is created for the trade.
                    const fields = {
                        userId,
                        source: 'bot',
                        botTradeId,
                        strategyId: String(trade.strategyId),
                        symbol: String(trade.symbol).toUpperCase(),
                        side,
                        market: isForexTrade ? 'forex' : 'futures',
                        assetClass: isForexTrade ? 'forex' : 'crypto',
                        accountCurrency: isForexTrade ? (trade.conditionsMet?.accountCurrency || 'USD') : 'USDT',
                        tradeId: isForexTrade ? String(trade.conditionsMet?.tradeId || '') : '',
                        orderType: 'Market',
                        status: closed ? 'closed' : 'open',
                        exchange,
                        venue,
                        timeframe,
                        entryPrice: Number(trade.entryPrice) || 0,
                        exitPrice,
                        quantity: Number(isForexTrade ? (trade.units || trade.quantity) : trade.quantity) || 0,
                        leverage: Math.max(1, Number(trade.leverage) || 1),
                        stopLoss,
                        takeProfit,
                        openedAt: trade.openedAt || trade.createdAt || new Date(),
                        filledAt: trade.openedAt || trade.createdAt || new Date(),
                        closedAt: closed ? (trade.closedAt || null) : null,
                        pnl: closed ? pnl : 0,
                        fees: closed ? fees : 0,
                        closeReason,
                        setup,
                        notes,
                        orderId: String(trade.conditionsMet?.entryOrderId || ''),
                    };
                    try {
                        doc = await JournalTrade.findOneAndUpdate(
                            { userId, botTradeId },
                            { $setOnInsert: fields },
                            { new: true, upsert: true, setDefaultsOnInsert: true },
                        );
                    } catch (error) {
                        if (error.code !== 11000) throw error;
                        doc = await JournalTrade.findOne({ userId, botTradeId });
                    }
                    if (!doc) continue;
                    if (doc.createdAt && Date.now() - new Date(doc.createdAt).getTime() < 5000) created += 1;
                    try { await charts.ensureChart(doc, 'entry'); } catch (_) {}
                    if (closed) { try { await charts.ensureChart(doc, 'exit'); } catch (_) {} }
                    continue;
                }

                const patch = {};
                if (closed && doc.status !== 'closed') {
                    Object.assign(patch, {
                        status: 'closed',
                        exitPrice,
                        closedAt: trade.closedAt || new Date(),
                        pnl,
                        fees,
                        closeReason,
                    });
                } else if (!closed) {
                    if (Math.abs((Number(doc.entryPrice) || 0) - (Number(trade.entryPrice) || 0)) > 1e-9) patch.entryPrice = Number(trade.entryPrice) || 0;
                    if (Math.abs((Number(doc.quantity) || 0) - (Number(trade.quantity) || 0)) > 1e-9) patch.quantity = Number(trade.quantity) || 0;
                    if (stopLoss !== (Number(doc.stopLoss) || 0)) patch.stopLoss = stopLoss;
                    if (takeProfit !== (Number(doc.takeProfit) || 0)) patch.takeProfit = takeProfit;
                }
                if (Object.keys(patch).length) {
                    Object.assign(doc, patch);
                    await doc.save();
                    updated += 1;
                }

                if (closed) {
                    if (!doc.exitChart) { try { await charts.ensureChart(doc, 'exit'); } catch (_) {} }
                    const hasEntryShot = (doc.screenshots || []).some((s) => s.kind === 'entry');
                    if (!hasEntryShot && !doc.entryChart) {
                        try { await charts.ensureChart(doc, 'entry'); } catch (_) {}
                    }
                } else if (!doc.entryChart) {
                    try { await charts.ensureChart(doc, 'entry'); } catch (_) {}
                }
            } catch (error) {
                console.warn(`[journal-bot] ${trade.symbol}: ${error.message}`);
            }
        }

        return { created: created + derived.created, updated: updated + derived.updated };
    } finally {
        running.delete(userId);
    }
}

async function syncAllBotUsers() {
    if (syncingAll) return; // don't overlap passes
    syncingAll = true;
    try {
        let userIds = [];
        try {
            const since = new Date(Date.now() - WINDOW_MS);
            const baseIds = await BotTrade.distinct('userId', { $or: [{ status: 'open' }, { $or: [{ openedAt: { $gte: since } }, { createdAt: { $gte: since } }] }] });
            const dcaIds = await DcaDeal.distinct('userId', { status: { $in: ['completed', 'cancelled'] } }).catch(() => []); // DCA-24: no window cliff
            const gridIds = await GridFill.distinct('userId', { filledAt: { $gte: since } }).catch(() => []);
            userIds = [...new Set([...baseIds, ...dcaIds, ...gridIds].map(String))];
        } catch (_) {
            return;
        }
        if (!userIds.length) return;
        let cursor = 0;
        const worker = async () => {
            while (cursor < userIds.length) {
                const userId = userIds[cursor++];
                try { await syncUserBotJournal(userId); } catch (_) { /* next tick */ }
            }
        };
        await Promise.all(Array.from({ length: Math.min(SYNC_CONCURRENCY, userIds.length) }, () => worker()));
    } finally {
        syncingAll = false;
    }
}

let timer = null;
function startBotJournalSync(intervalMs = 20000) {
    if (timer) return timer;
    timer = setInterval(() => { syncAllBotUsers().catch(() => {}); }, intervalMs);
    if (typeof timer.unref === 'function') timer.unref();
    setTimeout(() => { syncAllBotUsers().catch(() => {}); }, 5000).unref?.();
    return timer;
}

module.exports = { syncUserBotJournal, syncAllBotUsers, startBotJournalSync, syncDerivedBotJournal };
