'use strict';

const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const mongoose = require('mongoose');
const { JournalTrade, JournalDismissal } = require('./models');
const charts = require('./journal_charts');
const journalSync = require('./journal_sync');
const logic = require('./journal_logic');

const router = express.Router();

const UPLOAD_DIR = path.join(__dirname, 'uploads', 'journal');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const SYMBOL_RE = /^[A-Z0-9_]{2,24}$/;
const SIDES = new Set(['LONG', 'SHORT']);
const SOURCES = new Set(['manual', 'terminal', 'bot']);
const EMOTIONS = new Set(['', 'calm', 'confident', 'fomo', 'fear', 'revenge', 'bored', 'greedy']);
const MAX_TAGS = 12;

function cleanString(value, max = 2000) { return String(value == null ? '' : value).trim().slice(0, max); }
function cleanNumber(value, fallback = 0) { const n = Number(value); return Number.isFinite(n) ? n : fallback; }
function cleanTags(value) {
    const list = Array.isArray(value) ? value : String(value || '').split(',');
    return [...new Set(list.map((tag) => cleanString(tag, 32).toLowerCase()).filter(Boolean))].slice(0, MAX_TAGS);
}
function cleanDate(value, fallback = null) {
    if (!value) return fallback;
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? fallback : d;
}

// Strict validation (JRNL-22): size checked pre-decode, strict base64, full
// magic signatures incl. RIFF header for WebP. Returns {shot} or {error}.
function saveDataUrlImage(dataUrl, userId) {
    const decoded = logic.decodeDataUrlImage(dataUrl);
    if (decoded.error) return { error: decoded.error };
    const name = `j_${Date.now()}_${crypto.randomBytes(6).toString('hex')}.${decoded.ext}`;
    fs.writeFileSync(path.join(UPLOAD_DIR, name), decoded.buffer);
    return {
        shot: {
            id: crypto.randomUUID(), url: `/uploads/journal/${name}`, file: name,
            ownerId: String(userId || ''), sizeBytes: decoded.bytes,
        },
    };
}
function unlinkShot(shot) {
    const name = path.basename(String(shot?.url || shot?.file || ''));
    if (!name) return;
    try { fs.unlinkSync(path.join(UPLOAD_DIR, name)); } catch (_) { /* already gone */ }
}
// Delete a file only when no journal entry (any user) still references it —
// shared references must not break each other (JRNL-10). Call AFTER the DB
// reference has been removed.
async function removeScreenshotFilesIfUnreferenced(shots) {
    for (const shot of shots || []) {
        const url = String(shot?.url || '');
        if (!url) continue;
        const refs = await JournalTrade.countDocuments({ 'screenshots.url': url }).catch(() => 1);
        if (refs === 0) unlinkShot(shot);
    }
}
async function userScreenshotUsage(userId) {
    const rows = await JournalTrade.aggregate([
        { $match: { userId } },
        { $unwind: '$screenshots' },
        { $group: { _id: null, count: { $sum: 1 }, bytes: { $sum: { $ifNull: ['$screenshots.sizeBytes', 0] } } } },
    ]).catch(() => []);
    return { count: rows[0]?.count || 0, bytes: rows[0]?.bytes || 0 };
}
async function checkQuota(userId, addBytes) {
    const usage = await userScreenshotUsage(userId);
    return logic.quotaExceeded({ ...usage, addBytes });
}
// Screenshot references supplied by a client must already belong to that user
// (JRNL-10): a known URL from another account is rejected, never attached.
async function assertOwnedScreenshotRefs(userId, shots) {
    for (const shot of shots || []) {
        const owner = await JournalTrade.exists({
            userId, screenshots: { $elemMatch: { url: shot.url, ownerId: String(userId) } },
        }).catch(() => null);
        // Legacy shots predate ownerId: accept only if on the caller's own entry.
        const legacy = owner || await JournalTrade.exists({ userId, 'screenshots.url': shot.url }).catch(() => null);
        if (!legacy) {
            const err = new Error('Screenshot reference does not belong to your account.');
            err.status = 403;
            throw err;
        }
        shot.ownerId = String(userId);
    }
}
function parseScreenshots(value) {
    if (!Array.isArray(value)) return null;
    return value.map((shot) => {
        const url = cleanString(shot?.url, 500);
        if (!/^\/uploads\/journal\/[A-Za-z0-9._-]+$/.test(url)) return null;
        return {
            id: cleanString(shot?.id, 80) || crypto.randomUUID(), url,
            kind: ['entry', 'exit', 'manual'].includes(shot?.kind) ? shot.kind : 'manual',
            caption: cleanString(shot?.caption, 200), takenAt: cleanDate(shot?.takenAt, new Date()),
            ownerId: '', sizeBytes: Math.max(0, cleanNumber(shot?.sizeBytes)),
        };
    }).filter(Boolean).slice(0, logic.MAX_SCREENSHOTS_PER_ENTRY);
}

function buildPayload(body = {}, { partial = false } = {}) {
    const out = {};
    const set = (key, fn) => { if (partial && body[key] === undefined) return; out[key] = fn(body[key]); };
    set('source', (v) => (SOURCES.has(v) ? v : 'manual'));
    set('assetClass', (v) => (v === 'forex' ? 'forex' : 'crypto'));
    set('accountCurrency', (v) => cleanString(v, 8).toUpperCase().replace(/[^A-Z0-9]/g, ''));
    set('tradeId', (v) => cleanString(v, 80));
    set('symbol', (v) => {
        let s = cleanString(v, 24).toUpperCase().replace(/[^A-Z0-9_]/g, '');
        if (/^[A-Z]{6}$/.test(s) && /^(EUR|GBP|AUD|NZD|USD|CAD|CHF|JPY|XAU|XAG|XPT|XPD)/.test(s)) s = `${s.slice(0, 3)}_${s.slice(3)}`;
        if (!SYMBOL_RE.test(s)) throw new Error('Symbol is required, for example BTCUSDT or EUR_USD.');
        return s;
    });
    set('side', (v) => {
        const s = cleanString(v, 8).toUpperCase();
        if (!SIDES.has(s)) throw new Error('Side must be LONG or SHORT.');
        return s;
    });
    set('market', (v) => (v === 'spot' ? 'spot' : v === 'forex' ? 'forex' : 'futures'));
    set('orderType', (v) => cleanString(v, 20));
    set('status', (v) => (['closed', 'cancelled', 'pending', 'open'].includes(v) ? v : 'open'));
    set('exchange', (v) => (['binance', 'bybit', 'oanda'].includes(v) ? v : ''));
    set('venue', (v) => (['demo', 'live', 'practice'].includes(v) ? v : ''));
    set('timeframe', (v) => charts.normalizeTimeframe(v));
    set('entryPrice', (v) => cleanNumber(v));
    set('exitPrice', (v) => cleanNumber(v));
    set('quantity', (v) => cleanNumber(v));
    set('leverage', (v) => Math.min(125, Math.max(1, cleanNumber(v, 1))));
    set('stopLoss', (v) => Math.max(0, cleanNumber(v)));
    set('takeProfit', (v) => Math.max(0, cleanNumber(v)));
    set('openedAt', (v) => cleanDate(v, new Date()));
    set('closedAt', (v) => (v ? cleanDate(v, null) : null));
    set('pnl', (v) => cleanNumber(v));
    set('fees', (v) => cleanNumber(v)); // sign validated, not silently clamped (JRNL-14)
    set('funding', (v) => cleanNumber(v));
    set('quoteToAccountRate', (v) => Math.max(0, cleanNumber(v)));
    set('setup', (v) => cleanString(v, 80));
    set('emotion', (v) => { const e = cleanString(v, 20).toLowerCase(); return EMOTIONS.has(e) ? e : ''; });
    set('rating', (v) => Math.min(5, Math.max(0, Math.round(cleanNumber(v)))));
    set('tags', cleanTags);
    set('mistakes', (v) => cleanString(v, 2000));
    set('notes', (v) => cleanString(v, 8000));
    set('orderId', (v) => cleanString(v, 80));
    set('strategyId', (v) => cleanString(v, 80));
    if (body.screenshots !== undefined) out.screenshots = parseScreenshots(body.screenshots) || [];
    return out;
}

// Freeze initial SL/TP/risk the first time they are known (JRNL-16); recompute
// stored R from initial risk, clearing it when not closed / no initial risk.
function freezeInitialRisk(doc) {
    if (!(doc.initialStopLoss > 0) && doc.stopLoss > 0) doc.initialStopLoss = doc.stopLoss;
    if (!(doc.initialTakeProfit > 0) && doc.takeProfit > 0) doc.initialTakeProfit = doc.takeProfit;
    const risk = logic.initialRisk({ ...doc, rate: doc.quoteToAccountRate });
    if (risk > 0) doc.initialRisk = risk;
    doc.rMultiple = logic.rMultipleFor(doc);
    return doc;
}
function withDerived(trade) {
    const doc = typeof trade.toObject === 'function' ? trade.toObject() : { ...trade };
    doc.rMultiple = logic.rMultipleFor(doc); // stale stored R never survives (JRNL-16)
    doc.closeReason = logic.normalizeCloseReason(doc.closeReason);
    if (doc.remainingQuantity == null && doc.status !== 'closed') doc.remainingQuantity = doc.quantity;
    return doc;
}
function validationError(errors) {
    const err = new Error(Object.values(errors)[0] || 'Invalid journal entry.');
    err.status = 400; err.fields = errors;
    return err;
}
// Server-side manual PnL (JRNL-13): when the client asks to calculate (or sends
// no pnl for a closed forex trade), compute with contract/quote conversion.
function applyManualPnl(payload, body) {
    const wantsCalc = body?.calculatePnl === true || (payload.assetClass === 'forex' && payload.status === 'closed' && body?.pnl === undefined);
    if (!wantsCalc || payload.status !== 'closed') return;
    if (payload.assetClass === 'forex') {
        const res = logic.forexPnl({
            symbol: payload.symbol, side: payload.side, entryPrice: payload.entryPrice,
            exitPrice: payload.exitPrice, quantity: payload.quantity, fees: payload.fees,
            accountCurrency: payload.accountCurrency || 'USD', rate: payload.quoteToAccountRate,
        });
        if (res.pnl == null) throw validationError({ quoteToAccountRate: res.error });
        payload.pnl = res.pnl;
        payload.quoteToAccountRate = res.rate;
    } else {
        const dir = payload.side === 'SHORT' ? -1 : 1;
        payload.pnl = logic.round((payload.exitPrice - payload.entryPrice) * payload.quantity * dir - Math.abs(payload.fees), 2);
    }
}

// Stats via aggregation pipeline (JRNL-18): no chart snapshots or screenshot
// payloads are loaded; grouping happens in Mongo.
async function aggregateStats(filter) {
    const rExpr = {
        $cond: [
            { $and: [{ $eq: ['$status', 'closed'] }, { $gt: [{ $ifNull: ['$initialRisk', 0] }, 0] }] },
            { $divide: [{ $ifNull: ['$pnl', 0] }, '$initialRisk'] }, null,
        ],
    };
    const [summaryRows, setupRows] = await Promise.all([
        JournalTrade.aggregate([
            { $match: filter },
            { $project: { status: 1, pnl: 1, funding: 1, r: rExpr } },
            {
                $group: {
                    _id: null,
                    total: { $sum: { $cond: [{ $eq: ['$status', 'cancelled'] }, 0, 1] } },
                    cancelled: { $sum: { $cond: [{ $eq: ['$status', 'cancelled'] }, 1, 0] } },
                    pending: { $sum: { $cond: [{ $eq: ['$status', 'pending'] }, 1, 0] } },
                    open: { $sum: { $cond: [{ $eq: ['$status', 'open'] }, 1, 0] } },
                    closed: { $sum: { $cond: [{ $eq: ['$status', 'closed'] }, 1, 0] } },
                    wins: { $sum: { $cond: [{ $and: [{ $eq: ['$status', 'closed'] }, { $gt: ['$pnl', 0] }] }, 1, 0] } },
                    losses: { $sum: { $cond: [{ $and: [{ $eq: ['$status', 'closed'] }, { $lt: ['$pnl', 0] }] }, 1, 0] } },
                    breakevens: { $sum: { $cond: [{ $and: [{ $eq: ['$status', 'closed'] }, { $eq: ['$pnl', 0] }] }, 1, 0] } },
                    netPnl: { $sum: { $cond: [{ $eq: ['$status', 'closed'] }, { $ifNull: ['$pnl', 0] }, 0] } },
                    funding: { $sum: { $cond: [{ $eq: ['$status', 'closed'] }, { $ifNull: ['$funding', 0] }, 0] } },
                    grossWin: { $sum: { $cond: [{ $and: [{ $eq: ['$status', 'closed'] }, { $gt: ['$pnl', 0] }] }, '$pnl', 0] } },
                    grossLoss: { $sum: { $cond: [{ $and: [{ $eq: ['$status', 'closed'] }, { $lt: ['$pnl', 0] }] }, { $abs: '$pnl' }, 0] } },
                    rSum: { $sum: { $ifNull: ['$r', 0] } },
                    rCount: { $sum: { $cond: [{ $eq: ['$r', null] }, 0, 1] } },
                    bestTrade: { $max: { $cond: [{ $eq: ['$status', 'closed'] }, '$pnl', null] } },
                    worstTrade: { $min: { $cond: [{ $eq: ['$status', 'closed'] }, '$pnl', null] } },
                },
            },
        ]),
        JournalTrade.aggregate([
            { $match: { ...filter, status: 'closed' } },
            { $group: { _id: { $ifNull: ['$setup', ''] }, trades: { $sum: 1 }, wins: { $sum: { $cond: [{ $gt: ['$pnl', 0] }, 1, 0] } }, pnl: { $sum: { $ifNull: ['$pnl', 0] } } } },
            { $sort: { trades: -1 } }, { $limit: 8 },
        ]),
    ]);
    const s = summaryRows[0] || {};
    const decisive = (s.wins || 0) + (s.losses || 0);
    return {
        total: s.total || 0, open: s.open || 0, pending: s.pending || 0, closed: s.closed || 0,
        cancelled: s.cancelled || 0, wins: s.wins || 0, losses: s.losses || 0, breakevens: s.breakevens || 0,
        winRate: decisive ? Math.round(((s.wins || 0) / decisive) * 1000) / 10 : null,
        winRateDefinition: 'wins / (wins + losses), breakevens excluded',
        netPnl: logic.round(s.netPnl || 0, 2), funding: logic.round(s.funding || 0, 2),
        profitFactor: s.grossLoss > 0 ? Math.round(((s.grossWin || 0) / s.grossLoss) * 100) / 100 : null,
        profitFactorInfinite: !(s.grossLoss > 0) && (s.grossWin || 0) > 0,
        avgR: s.rCount ? Math.round(((s.rSum || 0) / s.rCount) * 100) / 100 : null,
        bestTrade: s.closed ? (s.bestTrade ?? null) : null,
        worstTrade: s.closed ? (s.worstTrade ?? null) : null,
        bySetup: setupRows.map((r) => ({ setup: r._id || 'Unlabelled', trades: r.trades, wins: r.wins, pnl: logic.round(r.pnl, 2) })),
    };
}

function buildFilter(req) {
    const { status, symbol, source, q, tag, from, to, basis, assetClass } = req.query;
    const dateField = basis === 'closed' ? 'closedAt' : 'openedAt';
    const filter = { userId: req.session.userId };
    if (assetClass === 'forex') filter.assetClass = 'forex';
    else if (assetClass === 'crypto') filter.assetClass = { $in: ['crypto', null] };
    if (status === 'open') filter.status = { $in: ['open', 'pending'] };
    else if (['pending', 'closed', 'cancelled'].includes(status)) filter.status = status;
    if (symbol) filter.symbol = String(symbol).toUpperCase();
    if (source && SOURCES.has(source)) filter.source = source;
    if (tag) filter.tags = String(tag).toLowerCase();
    if (from || to) {
        const fromDate = from ? new Date(from) : null;
        const toDate = to ? new Date(to) : null;
        if ((fromDate && Number.isNaN(fromDate.getTime())) || (toDate && Number.isNaN(toDate.getTime()))) throw validationError({ from: 'That date filter is not a valid date and time.' });
        if (fromDate && toDate && fromDate > toDate) throw validationError({ from: 'The "from" date must be before the "to" date.' });
        filter[dateField] = {};
        if (fromDate) filter[dateField].$gte = fromDate;
        if (toDate) filter[dateField].$lte = toDate;
    }
    if (q) {
        const rx = new RegExp(String(q).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
        filter.$or = [{ symbol: rx }, { setup: rx }, { notes: rx }, { mistakes: rx }, { tags: rx }];
    }
    return filter;
}

router.get('/', async (req, res) => {
    try {
        const filter = buildFilter(req);
        const { limit, page, offset } = logic.parsePagination(req.query, { defaultLimit: 100 });
        const [trades, total, stats] = await Promise.all([
            JournalTrade.find(filter).select('-entryChart -exitChart')
                .sort({ openedAt: -1, _id: -1 }).skip(offset).limit(limit).lean(),
            JournalTrade.countDocuments(filter),
            aggregateStats(filter),
        ]);
        res.json({
            ok: true, trades: trades.map(withDerived), stats,
            total, page, limit, pageCount: Math.max(1, Math.ceil(total / limit)),
        });
    } catch (error) {
        res.status(error.status || 500).json({ ok: false, error: error.message, fields: error.fields });
    }
});

router.get('/stats', async (req, res) => {
    try {
        res.json({ ok: true, stats: await aggregateStats(buildFilter(req)) });
    } catch (error) {
        res.status(error.status || 500).json({ ok: false, error: error.message });
    }
});

router.get('/:id', async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ ok: false, error: 'Entry not found.' });
        const trade = await JournalTrade.findOne({ _id: req.params.id, userId: req.session.userId }).lean();
        if (!trade) return res.status(404).json({ ok: false, error: 'Entry not found.' });
        res.json({ ok: true, trade: withDerived(trade) });
    } catch (error) { res.status(500).json({ ok: false, error: error.message }); }
});

router.post('/', async (req, res) => {
    let saved = null;
    try {
        const userId = req.session.userId;
        const payload = buildPayload(req.body || {});
        payload.source = 'manual'; // manual create can never forge terminal/bot (JRNL-14)
        payload.orderId = ''; payload.exchange = ''; payload.venue = ''; payload.tradeId = '';
        applyManualPnl(payload, req.body || {});
        const errors = logic.validateJournalTrade(payload);
        if (Object.keys(errors).length) throw validationError(errors);
        const screenshots = payload.screenshots || [];
        delete payload.screenshots;
        await assertOwnedScreenshotRefs(userId, screenshots);
        if (req.body?.screenshotDataUrl) {
            const out = saveDataUrlImage(req.body.screenshotDataUrl, userId);
            if (out.error) return res.status(400).json({ ok: false, error: out.error });
            saved = out.shot;
            const quota = await checkQuota(userId, saved.sizeBytes);
            if (quota) { unlinkShot(saved); return res.status(413).json({ ok: false, error: quota }); }
            screenshots.push({ ...saved, kind: 'manual', caption: cleanString(req.body.screenshotCaption, 200), takenAt: new Date() });
        }
        freezeInitialRisk(payload);
        const trade = await JournalTrade.create({ ...payload, userId, screenshots });
        res.json({ ok: true, trade: withDerived(trade) });
    } catch (error) {
        if (saved) unlinkShot(saved); // no orphan on create failure (JRNL-22)
        res.status(error.status || 400).json({ ok: false, error: error.message, fields: error.fields });
    }
});

// Terminal auto-journal. Dedupe scoped by source/exchange/market/venue (JRNL-08).
router.post('/auto', async (req, res) => {
    let saved = null;
    try {
        const userId = req.session.userId;
        const body = req.body || {};
        const payload = buildPayload({ ...body, source: 'terminal' });
        payload.source = 'terminal';
        delete payload.screenshots;
        const errors = logic.validateJournalTrade({ ...payload, status: payload.status === 'closed' ? 'open' : payload.status, closedAt: null });
        if (Object.keys(errors).length) throw validationError(errors);
        const identity = {
            userId, source: 'terminal', exchange: payload.exchange, market: payload.market,
            venue: payload.venue, orderId: payload.orderId,
        };
        if (payload.orderId) {
            const existing = await JournalTrade.findOne(identity).lean();
            if (existing) {
                console.info(`[journal] duplicate auto entry skipped ${logic.orderIdentityKey(identity)}`);
                if (payload.exchange && !existing.entryChart && !(existing.screenshots || []).some((s) => s.kind === 'entry')) {
                    setImmediate(async () => {
                        try { const doc = await JournalTrade.findById(existing._id); if (doc) await charts.ensureChart(doc, 'entry'); } catch (_) {}
                    });
                }
                return res.json({ ok: true, trade: withDerived(existing), duplicate: true });
            }
        }
        const screenshots = [];
        if (body.screenshotDataUrl) {
            const out = saveDataUrlImage(body.screenshotDataUrl, userId);
            if (!out.error) {
                saved = out.shot;
                const quota = await checkQuota(userId, saved.sizeBytes);
                if (quota) { unlinkShot(saved); saved = null; }
                else screenshots.push({ ...saved, kind: 'entry', caption: '', takenAt: new Date() });
            }
        }
        freezeInitialRisk(payload);
        let trade;
        try {
            trade = await JournalTrade.create({ ...payload, userId, screenshots });
        } catch (error) {
            if (error.code === 11000 && payload.orderId) {
                if (saved) unlinkShot(saved);
                const existing = await JournalTrade.findOne(identity).lean();
                if (existing) return res.json({ ok: true, trade: withDerived(existing), duplicate: true });
            }
            throw error;
        }
        res.json({ ok: true, trade: withDerived(trade) });
        if (!screenshots.length && trade.exchange) {
            setImmediate(async () => {
                try { const doc = await JournalTrade.findById(trade._id); if (doc) await charts.ensureChart(doc, 'entry'); } catch (_) {}
            });
        }
    } catch (error) {
        if (saved) unlinkShot(saved);
        res.status(error.status || 400).json({ ok: false, error: error.message, fields: error.fields });
    }
});

router.post('/sync', async (req, res) => {
    try {
        const symbol = cleanString(req.body?.symbol, 24).toUpperCase();
        const result = await journalSync.syncUserJournal(req.session.userId, symbol ? { symbol } : {});
        const journalBot = require('./journal_bot');
        const bot = await journalBot.syncUserBotJournal(req.session.userId).catch(() => null);
        res.json({ ok: true, ...result, bot });
    } catch (error) { res.status(500).json({ ok: false, error: error.message }); }
});

router.post('/bulk-delete', async (req, res) => {
    try {
        const userId = req.session.userId;
        const raw = Array.isArray(req.body?.ids) ? req.body.ids : [];
        const ids = [...new Set(raw.map((id) => String(id || '').trim()).filter((id) => mongoose.isValidObjectId(id)))].slice(0, 500);
        if (!ids.length) return res.status(400).json({ ok: false, error: 'Pick at least one entry to delete.' });
        const trades = await JournalTrade.find({ _id: { $in: ids }, userId }).select('_id screenshots source botTradeId').lean();
        if (!trades.length) return res.json({ ok: true, deleted: 0 });
        const foundIds = trades.map((t) => t._id);
        await JournalTrade.deleteMany({ _id: { $in: foundIds }, userId });
        await removeScreenshotFilesIfUnreferenced(trades.flatMap((t) => t.screenshots || []));
        const botRefs = trades.filter((t) => t.source === 'bot' && t.botTradeId).map((t) => t.botTradeId);
        if (botRefs.length) {
            await JournalDismissal.bulkWrite(botRefs.map((refId) => ({
                updateOne: { filter: { userId, kind: 'bot', refId }, update: { $setOnInsert: { userId, kind: 'bot', refId } }, upsert: true },
            })), { ordered: false }).catch(() => {});
        }
        res.json({ ok: true, deleted: foundIds.length });
    } catch (error) { res.status(400).json({ ok: false, error: error.message }); }
});

// Exit screenshot: identity first (journalId/orderId); fallback verifies
// price/qty/time and refuses ambiguous matches (JRNL-09).
router.post('/attach-exit-shot', async (req, res) => {
    let saved = null;
    try {
        const userId = req.session.userId;
        const body = req.body || {};
        const symbol = cleanString(body.symbol, 24).toUpperCase();
        const journalId = cleanString(body.journalId || body.entryId, 80);
        const orderId = cleanString(body.orderId, 80);
        if (!journalId && !orderId && !SYMBOL_RE.test(symbol)) return res.status(400).json({ ok: false, error: 'Symbol, journalId or orderId is required.' });
        const out = saveDataUrlImage(body.screenshotDataUrl, userId);
        if (out.error) return res.status(400).json({ ok: false, error: out.error });
        saved = out.shot;
        const quota = await checkQuota(userId, saved.sizeBytes);
        if (quota) { unlinkShot(saved); return res.status(413).json({ ok: false, error: quota }); }

        const base = { userId, source: 'terminal' };
        if (journalId) {
            if (!mongoose.isValidObjectId(journalId)) { unlinkShot(saved); return res.status(400).json({ ok: false, error: 'Invalid journalId.' }); }
            base._id = journalId;
        } else if (orderId) base.orderId = orderId;
        else {
            base.symbol = symbol;
            const side = cleanString(body.side, 8).toUpperCase();
            if (SIDES.has(side)) base.side = side;
            base.status = { $in: ['open', 'closed'] };
        }
        const candidates = await JournalTrade.find(base).sort({ openedAt: -1 }).limit(20).lean();
        const pool = journalId || orderId ? candidates : candidates.filter((t) => t.status === 'open'
            || (t.closedAt && new Date(t.closedAt).getTime() >= Date.now() - 30 * 60000));
        const { trade, error } = logic.selectExitShotTarget(pool, {
            journalId, orderId, exitPrice: body.exitPrice, quantity: body.quantity, closedAt: body.closedAt,
        });
        if (!trade) { unlinkShot(saved); return res.status(409).json({ ok: false, attached: false, error }); }
        if ((trade.screenshots || []).some((s) => s.kind === 'exit')) {
            unlinkShot(saved);
            return res.json({ ok: true, attached: false });
        }
        // Atomic push guarded by per-entry cap — concurrent attaches both persist
        // or fail cleanly, never read-modify-write over each other (JRNL-22).
        const updated = await JournalTrade.findOneAndUpdate(
            { _id: trade._id, userId, $expr: { $lt: [{ $size: { $ifNull: ['$screenshots', []] } }, logic.MAX_SCREENSHOTS_PER_ENTRY] } },
            { $push: { screenshots: { ...saved, kind: 'exit', caption: cleanString(body.caption, 200) || 'Chart at close', takenAt: new Date() } } },
            { new: true },
        );
        if (!updated) { unlinkShot(saved); return res.status(409).json({ ok: false, attached: false, error: 'Screenshot limit for this entry reached.' }); }
        saved = null;
        res.json({ ok: true, attached: true, trade: withDerived(updated) });
    } catch (error) {
        if (saved) unlinkShot(saved);
        res.status(400).json({ ok: false, error: error.message });
    }
});

router.post('/:id/chart', async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ ok: false, error: 'Entry not found.' });
        const kind = req.body?.kind === 'exit' ? 'exit' : 'entry';
        const trade = await JournalTrade.findOne({ _id: req.params.id, userId: req.session.userId });
        if (!trade) return res.status(404).json({ ok: false, error: 'Entry not found.' });
        if (kind === 'exit' && !['closed', 'cancelled'].includes(trade.status)) return res.status(400).json({ ok: false, error: 'Trade is still open.' });
        if (kind === 'entry' && trade.status === 'pending') return res.json({ ok: false, error: 'Waiting for the limit order to fill.' });
        if ((trade.dismissedCharts || []).includes(kind)) return res.json({ ok: false, error: 'Chart removed from this entry.' });
        if (req.body?.refresh) {
            // Correction invalidation (JRNL-23): drop the stale snapshot and the
            // auto screenshot drawn from it so both regenerate from current data.
            const field = kind === 'exit' ? 'exitChart' : 'entryChart';
            const stale = (trade.screenshots || []).filter((s) => s.kind === kind);
            trade[field] = null;
            trade.screenshots = (trade.screenshots || []).filter((s) => s.kind !== kind);
            await trade.save();
            await removeScreenshotFilesIfUnreferenced(stale);
        }
        if (!trade.exchange) { try { await journalSync.inferExchangeContext(trade); } catch (_) {} }
        if (!trade.exchange) return res.json({ ok: false, error: 'No chart data for this entry.' });
        const chart = await charts.ensureChart(trade, kind);
        if (!chart) return res.json({ ok: false, error: 'No candles available yet.' });
        res.json({ ok: true, chart });
    } catch (error) { res.status(500).json({ ok: false, error: error.message }); }
});

router.post('/:id/screenshot', async (req, res) => {
    let saved = null;
    try {
        if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ ok: false, error: 'Entry not found.' });
        const userId = req.session.userId;
        const body = req.body || {};
        const out = saveDataUrlImage(body.screenshotDataUrl, userId);
        if (out.error) return res.status(400).json({ ok: false, error: out.error });
        saved = out.shot;
        const quota = await checkQuota(userId, saved.sizeBytes);
        if (quota) { unlinkShot(saved); return res.status(413).json({ ok: false, error: quota }); }
        const kind = ['entry', 'exit', 'manual'].includes(body.kind) ? body.kind : 'manual';
        const update = {
            $push: {
                screenshots: {
                    ...saved, kind,
                    caption: cleanString(body.caption, 200) || (kind === 'exit' ? 'Chart at close' : kind === 'entry' ? 'Chart at entry' : ''),
                    takenAt: new Date(),
                },
            },
        };
        if (kind !== 'manual') update.$pull = { dismissedCharts: kind };
        const trade = await JournalTrade.findOneAndUpdate(
            { _id: req.params.id, userId, $expr: { $lt: [{ $size: { $ifNull: ['$screenshots', []] } }, logic.MAX_SCREENSHOTS_PER_ENTRY] } },
            update, { new: true },
        );
        if (!trade) {
            unlinkShot(saved);
            const exists = await JournalTrade.exists({ _id: req.params.id, userId });
            return res.status(exists ? 409 : 404).json({ ok: false, error: exists ? 'Screenshot limit for this entry reached.' : 'Entry not found.' });
        }
        saved = null;
        res.json({ ok: true, trade: withDerived(trade) });
    } catch (error) {
        if (saved) unlinkShot(saved);
        res.status(400).json({ ok: false, error: error.message });
    }
});

router.put('/:id', async (req, res) => {
    let saved = null;
    try {
        if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ ok: false, error: 'Entry not found.' });
        const userId = req.session.userId;
        const existing = await JournalTrade.findOne({ _id: req.params.id, userId }).lean();
        if (!existing) return res.status(404).json({ ok: false, error: 'Entry not found.' });
        const payload = buildPayload(req.body || {}, { partial: true });
        // Identity/source immutable; auto entries: sync-owned fields rejected,
        // user fields (notes/tags/screenshots/…) always editable (JRNL-14/15).
        const violations = logic.autoEditViolations(existing, payload);
        if (violations.length) {
            throw validationError(Object.fromEntries(violations.map((k) => [k, `${k} is synced from the exchange and cannot be edited on an auto entry.`])));
        }
        for (const k of ['source', 'orderId', 'exchange', 'venue', 'tradeId']) delete payload[k];
        const merged = { ...existing, ...payload };
        if (existing.source === 'manual') {
            applyManualPnl(merged, req.body || {});
            if (merged.pnl !== existing.pnl) payload.pnl = merged.pnl;
            if (merged.quoteToAccountRate) payload.quoteToAccountRate = merged.quoteToAccountRate;
            const errors = logic.validateJournalTrade(merged);
            if (Object.keys(errors).length) throw validationError(errors);
            // Reopening / SL removal clears stale R; initial risk refreezes only
            // when the user edits entry/SL on a manual entry.
            if (payload.stopLoss !== undefined || payload.entryPrice !== undefined || payload.quantity !== undefined) {
                merged.initialStopLoss = merged.stopLoss || 0;
                merged.initialTakeProfit = merged.takeProfit || 0;
                merged.initialRisk = logic.initialRisk({ ...merged, rate: merged.quoteToAccountRate });
                payload.initialStopLoss = merged.initialStopLoss;
                payload.initialTakeProfit = merged.initialTakeProfit;
                payload.initialRisk = merged.initialRisk;
            }
            payload.rMultiple = logic.rMultipleFor(merged);
            // Chart snapshots drawn from old values are stale after a correction.
            if (['entryPrice', 'exitPrice', 'closedAt', 'openedAt', 'stopLoss', 'takeProfit'].some((k) => payload[k] !== undefined)) {
                payload.entryChart = null; payload.exitChart = null;
            }
        }
        let removedShots = [];
        if (payload.screenshots !== undefined) {
            await assertOwnedScreenshotRefs(userId, payload.screenshots);
            const kept = new Set(payload.screenshots.map((s) => s.url));
            removedShots = (existing.screenshots || []).filter((s) => !kept.has(s.url));
        }
        let shot = null;
        if (req.body?.screenshotDataUrl) {
            const out = saveDataUrlImage(req.body.screenshotDataUrl, userId);
            if (out.error) return res.status(400).json({ ok: false, error: out.error });
            saved = out.shot;
            const quota = await checkQuota(userId, saved.sizeBytes);
            if (quota) { unlinkShot(saved); return res.status(413).json({ ok: false, error: quota }); }
            const kind = ['entry', 'exit', 'manual'].includes(req.body.screenshotKind) ? req.body.screenshotKind : 'manual';
            shot = { ...saved, kind, caption: cleanString(req.body.caption ?? req.body.screenshotCaption, 200), takenAt: new Date() };
        }
        const update = {};
        if (Object.keys(payload).length) update.$set = payload;
        if (shot) update.$push = { screenshots: shot };
        if (!Object.keys(update).length) return res.json({ ok: true, trade: withDerived(existing) });
        const trade = await JournalTrade.findOneAndUpdate({ _id: req.params.id, userId }, update, { new: true, runValidators: true });
        if (!trade) {
            if (saved) unlinkShot(saved);
            return res.status(404).json({ ok: false, error: 'Entry not found.' });
        }
        saved = null;
        if (removedShots.length) await removeScreenshotFilesIfUnreferenced(removedShots);
        res.json({ ok: true, trade: withDerived(trade) });
    } catch (error) {
        if (saved) unlinkShot(saved);
        res.status(error.status || 400).json({ ok: false, error: error.message, fields: error.fields });
    }
});

router.delete('/:id/screenshot/:shotId', async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ ok: false, error: 'Entry not found.' });
        const userId = req.session.userId;
        const existing = await JournalTrade.findOne({ _id: req.params.id, userId }).select('screenshots source').lean();
        if (!existing) return res.status(404).json({ ok: false, error: 'Entry not found.' });
        const shot = (existing.screenshots || []).find((s) => String(s.id) === String(req.params.shotId));
        if (!shot) return res.json({ ok: true, trade: withDerived(existing) });
        // Atomic pull (JRNL-22); file unlinked only if unreferenced (JRNL-10).
        const update = { $pull: { screenshots: { id: shot.id } } };
        if (existing.source !== 'manual' && ['entry', 'exit'].includes(shot.kind)) {
            update.$addToSet = { dismissedCharts: shot.kind };
        }
        const trade = await JournalTrade.findOneAndUpdate({ _id: req.params.id, userId }, update, { new: true });
        await removeScreenshotFilesIfUnreferenced([shot]);
        res.json({ ok: true, trade: withDerived(trade) });
    } catch (error) { res.status(500).json({ ok: false, error: error.message }); }
});

router.delete('/:id', async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ ok: false, error: 'Entry not found.' });
        const trade = await JournalTrade.findOneAndDelete({ _id: req.params.id, userId: req.session.userId });
        if (!trade) return res.status(404).json({ ok: false, error: 'Entry not found.' });
        await removeScreenshotFilesIfUnreferenced(trade.screenshots);
        if (trade.source === 'bot' && trade.botTradeId) {
            await JournalDismissal.updateOne(
                { userId: req.session.userId, kind: 'bot', refId: trade.botTradeId },
                { $setOnInsert: { userId: req.session.userId, kind: 'bot', refId: trade.botTradeId } },
                { upsert: true },
            ).catch(() => {});
        }
        res.json({ ok: true });
    } catch (error) { res.status(500).json({ ok: false, error: error.message }); }
});

module.exports = router;
module.exports._test = { buildPayload, withDerived, freezeInitialRisk, aggregateStats, saveDataUrlImage };
