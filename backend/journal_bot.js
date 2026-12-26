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

const { BotTrade, JournalTrade, JournalDismissal, Strategy, BinanceStore, BybitStore } = require('./models');
const charts = require('./journal_charts');
const journalSync = require('./journal_sync');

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
        const since = new Date(Date.now() - WINDOW_MS);
        const trades = await BotTrade.find({
            userId,
            $or: [{ status: 'open' }, { $or: [{ openedAt: { $gte: since } }, { createdAt: { $gte: since } }] }],
        }).sort({ openedAt: 1 }).limit(200).lean();
        if (!trades.length) return { created: 0, updated: 0 };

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

        return { created, updated };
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
            userIds = await BotTrade.distinct('userId', { $or: [{ status: 'open' }, { $or: [{ openedAt: { $gte: since } }, { createdAt: { $gte: since } }] }] });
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

module.exports = { syncUserBotJournal, syncAllBotUsers, startBotJournalSync };
