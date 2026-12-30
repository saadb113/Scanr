'use strict';

// GRID-29: one ACTIVE grid bot per user + symbol + account, enforced by the DB.
//
// Every GridBot document that is starting / running / paused / error carries
// `activeSlot` = "userId:SYMBOL:account"; stopped bots carry null. The unique
// partial index on the string `activeSlot` makes a concurrent create/start fail
// closed even when two requests race between the application-level conflict
// check and the start claim (the loser gets a duplicate-key error, which the
// engines turn into a clear conflict message).
//
// MongoDB-portable: the partial filter is only `{ activeSlot: { $type: 'string' } }`
// (no $in/$or partial expressions, which need MongoDB 6+).

const { GridBot, BotLog } = require('../models');

const ACTIVE_STATUSES = ['starting', 'running', 'paused', 'error'];

function activeSlotFor(bot) {
    const userId = String(bot?.userId || '');
    const symbol = String(bot?.symbol || '').toUpperCase();
    const account = String(bot?.exchangeAccount || 'binance:mainnet').toLowerCase();
    if (!userId || !symbol) return null;
    return `${userId}:${symbol}:${account}`;
}

function isActiveSlotConflict(error) {
    return Number(error?.code) === 11000 || /E11000|duplicate key/i.test(String(error?.message || ''));
}

function activeConflictMessage(symbol) {
    return `Another grid bot is already active for ${String(symbol || '').toUpperCase()} on this account. Stop it before starting another.`;
}

// Boot migration for existing databases: give every active grid bot its slot
// (earliest started keeps it) and deactivate stale duplicates deterministically
// so the unique index can be built. Records are never deleted — history stays.
async function migrateActiveGridSlots() {
    const active = await GridBot.find({ status: { $in: ACTIVE_STATUSES } })
        .sort({ startedAt: 1, createdAt: 1, _id: 1 }).lean();
    const taken = new Set();
    let kept = 0;
    let deactivated = 0;
    for (const bot of active) {
        const slot = activeSlotFor(bot);
        if (!slot) continue;
        if (!taken.has(slot)) {
            taken.add(slot);
            kept += 1;
            if (bot.activeSlot !== slot) {
                await GridBot.updateOne({ _id: bot._id }, { $set: { activeSlot: slot } }).catch(() => {});
            }
            continue;
        }
        await GridBot.updateOne({ _id: bot._id }, {
            $set: {
                status: 'stopped',
                stoppedAt: new Date(),
                activeSlot: null,
                lastError: 'Deactivated at startup: another grid bot is already active for this symbol and account.',
            },
        }).catch(() => {});
        await BotLog.create({
            userId: bot.userId, strategyId: null, botType: 'grid', botId: String(bot._id), level: 'warn',
            message: `Grid bot "${bot.name || bot._id}" was also active on ${bot.symbol} — deactivated at startup; only one grid bot per symbol and account can run.`,
        }).catch(() => {});
        deactivated += 1;
    }
    return { scanned: active.length, kept, deactivated };
}

module.exports = {
    ACTIVE_STATUSES,
    activeSlotFor,
    isActiveSlotConflict,
    activeConflictMessage,
    migrateActiveGridSlots,
};
