'use strict';

const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const mongoose = require('mongoose');
const { JournalTrade, JournalDismissal } = require('./models');
const charts = require('./journal_charts');
const journalSync = require('./journal_sync');

const router = express.Router();

const UPLOAD_DIR = path.join(__dirname, 'uploads', 'journal');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const SYMBOL_RE = /^[A-Z0-9_]{2,24}$/;
const SIDES = new Set(['LONG', 'SHORT']);
const SOURCES = new Set(['manual', 'terminal', 'bot', 'smart_order']);
const EMOTIONS = new Set(['', 'calm', 'confident', 'fomo', 'fear', 'revenge', 'bored', 'greedy']);
const MAX_TAGS = 12;

function cleanString(value, max = 2000) {
    return String(value == null ? '' : value).trim().slice(0, max);
}

function cleanNumber(value, fallback = 0) {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
}

function cleanTags(value) {
    const list = Array.isArray(value) ? value : String(value || '').split(',');
    return [...new Set(list.map((tag) => cleanString(tag, 32).toLowerCase()).filter(Boolean))].slice(0, MAX_TAGS);
}

function cleanDate(value, fallback = null) {
    if (!value) return fallback;
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? fallback : d;
}

// "data:image/png;base64,...." -> a file in uploads/journal, returns its URL.
// Accepts any image mime and trims whitespace, then checks the real file magic
// bytes so a corrupt or non-image payload is never written.
function saveDataUrlImage(dataUrl) {
    const raw = String(dataUrl || '');
    const marker = raw.indexOf('base64,');
    if (marker < 0) return null;
    if (!raw.slice(0, marker).toLowerCase().startsWith('data:image/')) return null;
    const base64 = raw.slice(marker + 7).replace(/[^A-Za-z0-9+/=]/g, '');
    if (!base64) return null;
    const buffer = Buffer.from(base64, 'base64');
    if (buffer.length < 64 || buffer.length > 3 * 1024 * 1024) return null;
    const isPng = buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
    const isJpg = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    const isWebp = buffer.slice(8, 12).toString('ascii') === 'WEBP';
    if (!isPng && !isJpg && !isWebp) return null;
    const ext = isPng ? 'png' : isJpg ? 'jpg' : 'webp';
    const name = `j_${Date.now()}_${crypto.randomBytes(6).toString('hex')}.${ext}`;
    fs.writeFileSync(path.join(UPLOAD_DIR, name), buffer);
    return { id: crypto.randomUUID(), url: `/uploads/journal/${name}`, file: name };
}

function removeScreenshotFiles(screenshots) {
    for (const shot of screenshots || []) {
        const name = path.basename(String(shot.url || ''));
        if (!name) continue;
        try { fs.unlinkSync(path.join(UPLOAD_DIR, name)); } catch (_) { /* already gone */ }
    }
}

function parseScreenshots(value) {
    if (!Array.isArray(value)) return null;
    return value.map((shot) => {
        const url = cleanString(shot?.url, 500);
        if (!/^\/uploads\/journal\/[A-Za-z0-9._-]+$/.test(url)) return null;
        return {
            id: cleanString(shot?.id, 80) || crypto.randomUUID(),
            url,
            kind: ['entry', 'exit', 'manual'].includes(shot?.kind) ? shot.kind : 'manual',
            caption: cleanString(shot?.caption, 200),
            takenAt: cleanDate(shot?.takenAt, new Date()),
        };
    }).filter(Boolean).slice(0, 12);
}

function buildPayload(body = {}, { partial = false } = {}) {
    const out = {};
    const set = (key, fn) => {
        if (partial && body[key] === undefined) return;
        out[key] = fn(body[key]);
    };

    set('source', (v) => (SOURCES.has(v) ? v : 'manual'));
    set('assetClass', (v) => (v === 'forex' ? 'forex' : 'crypto'));
    set('accountCurrency', (v) => cleanString(v, 8).toUpperCase().replace(/[^A-Z0-9]/g, ''));
    set('tradeId', (v) => cleanString(v, 80));
    set('symbol', (v) => {
        let s = cleanString(v, 24).toUpperCase().replace(/[^A-Z0-9_]/g, '');
        if (/^[A-Z]{6}$/.test(s) && /^(EUR|GBP|AUD|NZD|USD|CAD|CHF|JPY|XAU|XAG|XPT|XPD)/.test(s)) {
            s = `${s.slice(0, 3)}_${s.slice(3)}`;
        }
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
    set('status', (v) => (v === 'closed' ? 'closed' : v === 'cancelled' ? 'cancelled' : v === 'pending' ? 'pending' : 'open'));
    set('exchange', (v) => (['binance', 'bybit', 'oanda'].includes(v) ? v : ''));
    set('venue', (v) => (['demo', 'live', 'practice'].includes(v) ? v : ''));
    set('timeframe', (v) => charts.normalizeTimeframe(v));
    set('entryPrice', (v) => Math.max(0, cleanNumber(v)));
    set('exitPrice', (v) => Math.max(0, cleanNumber(v)));
    set('quantity', (v) => Math.max(0, cleanNumber(v)));
    set('leverage', (v) => Math.min(125, Math.max(1, cleanNumber(v, 1))));
    set('stopLoss', (v) => Math.max(0, cleanNumber(v)));
    set('takeProfit', (v) => Math.max(0, cleanNumber(v)));
    set('openedAt', (v) => cleanDate(v, new Date()));
    set('closedAt', (v) => (v ? cleanDate(v, null) : null));
    set('pnl', (v) => cleanNumber(v));
    set('fees', (v) => Math.max(0, cleanNumber(v)));
    set('setup', (v) => cleanString(v, 80));
    set('emotion', (v) => {
        const e = cleanString(v, 20).toLowerCase();
        return EMOTIONS.has(e) ? e : '';
    });
    set('rating', (v) => Math.min(5, Math.max(0, Math.round(cleanNumber(v)))));
    set('tags', cleanTags);
    set('mistakes', (v) => cleanString(v, 2000));
    set('notes', (v) => cleanString(v, 8000));
    set('orderId', (v) => cleanString(v, 80));
    set('strategyId', (v) => cleanString(v, 80));

    if (body.screenshots !== undefined) {
        const shots = parseScreenshots(body.screenshots);
        out.screenshots = shots || [];
    }
    return out;
}

// Risk (in price terms) × qty gives 1R; PnL / that risk is the R multiple.
function withDerived(trade) {
    const doc = typeof trade.toObject === 'function' ? trade.toObject() : { ...trade };
    const stopOnRiskSide = doc.side === 'SHORT' ? doc.stopLoss > doc.entryPrice : doc.stopLoss < doc.entryPrice;
    const risk = doc.stopLoss > 0 && doc.entryPrice > 0 && doc.quantity > 0 && stopOnRiskSide
        ? Math.abs(doc.entryPrice - doc.stopLoss) * doc.quantity
        : 0;
    if (doc.status === 'closed' && risk > 0) {
        doc.rMultiple = Math.round((Number(doc.pnl) || 0) / risk * 100) / 100;
    } else {
        doc.rMultiple = null;
    }
    return doc;
}

function summarize(trades) {
    const active = trades.filter((t) => t.status !== 'cancelled');
    const closed = active.filter((t) => t.status === 'closed');
    const wins = closed.filter((t) => Number(t.pnl) > 0);
    const losses = closed.filter((t) => Number(t.pnl) < 0);
    const netPnl = closed.reduce((sum, t) => sum + (Number(t.pnl) || 0), 0);
    const grossWin = wins.reduce((sum, t) => sum + (Number(t.pnl) || 0), 0);
    const grossLoss = Math.abs(losses.reduce((sum, t) => sum + (Number(t.pnl) || 0), 0));
    const rValues = closed.map((t) => t.rMultiple).filter((v) => Number.isFinite(v));
    const bySetup = {};
    for (const t of closed) {
        const key = t.setup || 'Unlabelled';
        bySetup[key] = bySetup[key] || { setup: key, trades: 0, wins: 0, pnl: 0 };
        bySetup[key].trades += 1;
        if (Number(t.pnl) > 0) bySetup[key].wins += 1;
        bySetup[key].pnl += Number(t.pnl) || 0;
    }
    return {
        total: active.length,
        open: active.length - closed.length,
        closed: closed.length,
        wins: wins.length,
        losses: losses.length,
        winRate: closed.length ? Math.round((wins.length / closed.length) * 1000) / 10 : null,
        netPnl: Math.round(netPnl * 100) / 100,
        profitFactor: grossLoss > 0 ? Math.round((grossWin / grossLoss) * 100) / 100 : null,
        profitFactorInfinite: grossLoss === 0 && grossWin > 0,
        avgR: rValues.length ? Math.round((rValues.reduce((a, b) => a + b, 0) / rValues.length) * 100) / 100 : null,
        bestTrade: closed.length ? Math.max(...closed.map((t) => Number(t.pnl) || 0)) : null,
        worstTrade: closed.length ? Math.min(...closed.map((t) => Number(t.pnl) || 0)) : null,
        bySetup: Object.values(bySetup).sort((a, b) => b.trades - a.trades).slice(0, 8),
    };
}

router.get('/', async (req, res) => {
    try {
        const userId = req.session.userId;
        const { status, symbol, source, q, tag, from, to, basis, assetClass } = req.query;
        const dateField = basis === 'closed' ? 'closedAt' : 'openedAt';
        const filter = { userId };
        if (assetClass === 'forex') filter.assetClass = 'forex';
        // Legacy journal entries were saved before assetClass was stored; they
        // are all crypto trades, so include missing/null assetClass in crypto mode.
        else if (assetClass === 'crypto') filter.assetClass = { $in: ['crypto', null] };
        // "Open" includes limit orders still waiting for their fill.
        if (status === 'open') filter.status = { $in: ['open', 'pending'] };
        else if (status === 'pending' || status === 'closed') filter.status = status;
        if (symbol) filter.symbol = String(symbol).toUpperCase();
        if (source && SOURCES.has(source)) filter.source = source;
        if (tag) filter.tags = String(tag).toLowerCase();
        if (from || to) {
            const fromDate = from ? new Date(from) : null;
            const toDate = to ? new Date(to) : null;
            if ((fromDate && Number.isNaN(fromDate.getTime())) || (toDate && Number.isNaN(toDate.getTime()))) {
                return res.status(400).json({ ok: false, error: 'That date filter is not a valid date and time.' });
            }
            if (fromDate && toDate && fromDate > toDate) {
                return res.status(400).json({ ok: false, error: 'The "from" date must be before the "to" date.' });
            }
            filter[dateField] = {};
            if (fromDate) filter[dateField].$gte = fromDate;
            if (toDate) filter[dateField].$lte = toDate;
        }
        if (q) {
            const rx = new RegExp(String(q).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
            filter.$or = [{ symbol: rx }, { setup: rx }, { notes: rx }, { mistakes: rx }, { tags: rx }];
        }
        const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 100, 1), 500);
        const offset = Math.min(Math.max(parseInt(req.query.offset, 10) || 0, 0), 20000);
        // Chart candle snapshots stay out of the list payload; they are fetched
        // per entry when the journal needs to draw a screenshot.
        const trades = await JournalTrade.find(filter)
            .select('-entryChart -exitChart')
            .sort({ openedAt: -1 })
            .skip(offset)
            .limit(limit)
            .lean();
        const decorated = trades.map(withDerived);
        // Stats cover every trade that matches the filter, not only the first
        // page of the list (a journal with more than `limit` entries would
        // otherwise show a win rate and P&L for a truncated set).
        const statsDocs = await JournalTrade.find(filter)
            .select('status pnl stopLoss entryPrice quantity rMultiple setup')
            .lean();
        res.json({ ok: true, trades: decorated, total: statsDocs.length, offset, limit, stats: summarize(statsDocs.map(withDerived)) });
    } catch (error) {
        res.status(500).json({ ok: false, error: error.message });
    }
});

router.get('/stats', async (req, res) => {
    try {
        const trades = await JournalTrade.find({ userId: req.session.userId }).select('status pnl stopLoss entryPrice quantity rMultiple setup side').lean();
        res.json({ ok: true, stats: summarize(trades.map(withDerived)) });
    } catch (error) {
        res.status(500).json({ ok: false, error: error.message });
    }
});

router.get('/:id', async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ ok: false, error: 'Entry not found.' });
        const trade = await JournalTrade.findOne({ _id: req.params.id, userId: req.session.userId }).lean();
        if (!trade) return res.status(404).json({ ok: false, error: 'Entry not found.' });
        res.json({ ok: true, trade: withDerived(trade) });
    } catch (error) {
        res.status(500).json({ ok: false, error: error.message });
    }
});

router.post('/', async (req, res) => {
    try {
        const payload = buildPayload(req.body || {});
        const screenshots = [];
        if (req.body?.screenshotDataUrl) {
            const saved = saveDataUrlImage(req.body.screenshotDataUrl);
            // Never drop a screenshot the user attached without telling them.
            if (!saved) return res.status(400).json({ ok: false, error: 'Screenshot could not be read. Use a PNG, JPG or WebP image under 3 MB.' });
            screenshots.push({ id: saved.id, url: saved.url, kind: 'manual', caption: cleanString(req.body.screenshotCaption, 200), takenAt: new Date() });
        }
        const trade = await JournalTrade.create({ ...payload, userId: req.session.userId, screenshots });
        res.json({ ok: true, trade: withDerived(trade) });
    } catch (error) {
        res.status(400).json({ ok: false, error: error.message });
    }
});

// Called by the terminal right after an order is placed. One entry per order id,
// so a retried request cannot duplicate the journal record. The entry keeps the
// chart screenshot sent with it; when none could be taken (e.g. the user was on
// the TradingView chart) its entry candles are saved instead so the journal
// page can draw the entry chart screenshot.
router.post('/auto', async (req, res) => {
    try {
        const userId = req.session.userId;
        const body = req.body || {};
        const payload = buildPayload({ ...body, source: 'terminal' });
        if (payload.orderId) {
            const existing = await JournalTrade.findOne({ userId, orderId: payload.orderId }).lean();
            if (existing) {
                if (payload.exchange && !existing.entryChart && !(existing.screenshots || []).some((s) => s.kind === 'entry')) {
                    setImmediate(async () => {
                        try {
                            const doc = await JournalTrade.findById(existing._id);
                            if (doc) await charts.ensureChart(doc, 'entry');
                        } catch (_) {}
                    });
                }
                return res.json({ ok: true, trade: withDerived(existing), duplicate: true });
            }
        }
        const screenshots = [];
        if (body.screenshotDataUrl) {
            const saved = saveDataUrlImage(body.screenshotDataUrl);
            if (saved) screenshots.push({ id: saved.id, url: saved.url, kind: 'entry', takenAt: new Date() });
        }
        let trade;
        try {
            trade = await JournalTrade.create({
                ...payload,
                userId,
                source: 'terminal',
                status: payload.status || 'open',
                screenshots,
            });
        } catch (error) {
            if (error.code === 11000 && payload.orderId) {
                const existing = await JournalTrade.findOne({ userId, orderId: payload.orderId }).lean();
                if (existing) return res.json({ ok: true, trade: withDerived(existing), duplicate: true });
            }
            throw error;
        }
        res.json({ ok: true, trade: withDerived(trade) });
        if (!screenshots.length && trade.exchange) {
            setImmediate(async () => {
                try {
                    const doc = await JournalTrade.findById(trade._id);
                    if (doc) await charts.ensureChart(doc, 'entry');
                } catch (_) {}
            });
        }
    } catch (error) {
        res.status(400).json({ ok: false, error: error.message });
    }
});

// Runs the exchange sync right now for this user (the background pass also
// runs every 15s). Called by the terminal after a manual close so the journal
// updates without waiting for the next tick.
router.post('/sync', async (req, res) => {
    try {
        const symbol = cleanString(req.body?.symbol, 24).toUpperCase();
        const result = await journalSync.syncUserJournal(req.session.userId, symbol ? { symbol } : {});
        // Strategy-bot trades are mirrored too (cheap when nothing changed).
        const journalBot = require('./journal_bot');
        const bot = await journalBot.syncUserBotJournal(req.session.userId).catch(() => null);
        res.json({ ok: true, ...result, bot });
    } catch (error) {
        res.status(500).json({ ok: false, error: error.message });
    }
});

// Deletes several entries at once (multi-select on the journal list). Only the
// caller's own entries are touched; their screenshot files go too, and deleted
// bot entries are remembered so the bot sync never mirrors them back.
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
        removeScreenshotFiles(trades.flatMap((t) => t.screenshots || []));
        const botRefs = trades.filter((t) => t.source === 'bot' && t.botTradeId).map((t) => t.botTradeId);
        if (botRefs.length) {
            await JournalDismissal.bulkWrite(botRefs.map((refId) => ({
                updateOne: {
                    filter: { userId, kind: 'bot', refId },
                    update: { $setOnInsert: { userId, kind: 'bot', refId } },
                    upsert: true,
                },
            })), { ordered: false }).catch(() => {});
        }
        res.json({ ok: true, deleted: foundIds.length });
    } catch (error) {
        res.status(400).json({ ok: false, error: error.message });
    }
});

// The terminal attaches a live chart screenshot captured at the moment a
// position is closed. It can arrive before the sync marks the entry closed
// (found open) or just after (found closed, still without an exit chart).
router.post('/attach-exit-shot', async (req, res) => {
    try {
        const userId = req.session.userId;
        const body = req.body || {};
        const symbol = cleanString(body.symbol, 24).toUpperCase();
        if (!SYMBOL_RE.test(symbol)) return res.status(400).json({ ok: false, error: 'Symbol is required.' });
        const saved = saveDataUrlImage(body.screenshotDataUrl);
        if (!saved) return res.status(400).json({ ok: false, error: 'Screenshot could not be read.' });

        const side = ['LONG', 'SHORT'].includes(cleanString(body.side, 8).toUpperCase()) ? cleanString(body.side, 8).toUpperCase() : '';
        const base = { userId, symbol, source: 'terminal' };
        if (side) base.side = side;

        let trade = await JournalTrade.findOne({ ...base, status: 'open' }).sort({ openedAt: -1 });
        if (!trade) {
            trade = await JournalTrade.findOne({
                ...base,
                status: 'closed',
                closedAt: { $gte: new Date(Date.now() - 30 * 60 * 1000) },
                'screenshots.kind': { $ne: 'exit' },
            }).sort({ closedAt: -1 });
        }
        if (!trade || (trade.screenshots || []).some((s) => s.kind === 'exit')) {
            // No matching entry, or its exit chart is already saved (for
            // example a manual close captured it a moment before this poll).
            removeScreenshotFiles([saved]);
            return res.json({ ok: true, attached: false });
        }
        trade.screenshots.push({
            id: saved.id,
            url: saved.url,
            kind: 'exit',
            caption: cleanString(body.caption, 200) || 'Chart at close',
            takenAt: new Date(),
        });
        await trade.save();
        res.json({ ok: true, attached: true, trade: withDerived(trade) });
    } catch (error) {
        res.status(400).json({ ok: false, error: error.message });
    }
});

// Returns the candle snapshot for an entry or exit chart, building it from the
// exchange's public klines if it is not stored yet.
router.post('/:id/chart', async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ ok: false, error: 'Entry not found.' });
        const kind = req.body?.kind === 'exit' ? 'exit' : 'entry';
        const trade = await JournalTrade.findOne({ _id: req.params.id, userId: req.session.userId });
        if (!trade) return res.status(404).json({ ok: false, error: 'Entry not found.' });
        if (kind === 'exit' && !['closed', 'cancelled'].includes(trade.status)) {
            return res.status(400).json({ ok: false, error: 'Trade is still open.' });
        }
        if (kind === 'entry' && trade.status === 'pending') {
            return res.json({ ok: false, error: 'Waiting for the limit order to fill.' });
        }
        if ((trade.dismissedCharts || []).includes(kind)) {
            // The user removed this chart screenshot on purpose — do not
            // draw it again behind their back.
            return res.json({ ok: false, error: 'Chart removed from this entry.' });
        }
        if (!trade.exchange) {
            // Older entries may not carry their exchange yet.
            try { await journalSync.inferExchangeContext(trade); } catch (_) { /* reported below */ }
        }
        if (!trade.exchange) return res.json({ ok: false, error: 'No chart data for this entry.' });
        const chart = await charts.ensureChart(trade, kind);
        if (!chart) return res.json({ ok: false, error: 'No candles available yet.' });
        res.json({ ok: true, chart });
    } catch (error) {
        res.status(500).json({ ok: false, error: error.message });
    }
});

// Saves a screenshot attached to an entry (used for the generated entry/exit
// chart images as well as manually added ones).
router.post('/:id/screenshot', async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ ok: false, error: 'Entry not found.' });
        const body = req.body || {};
        const saved = saveDataUrlImage(body.screenshotDataUrl);
        if (!saved) return res.status(400).json({ ok: false, error: 'Screenshot could not be read.' });
        const kind = ['entry', 'exit', 'manual'].includes(body.kind) ? body.kind : 'manual';
        const update = {
            $push: {
                screenshots: {
                    id: saved.id,
                    url: saved.url,
                    kind,
                    caption: cleanString(body.caption, 200) || (kind === 'exit' ? 'Chart at close' : kind === 'entry' ? 'Chart at entry' : ''),
                    takenAt: new Date(),
                },
            },
        };
        // An explicitly attached entry/exit chart replaces a previous removal.
        if (kind !== 'manual') update.$pull = { dismissedCharts: kind };
        const trade = await JournalTrade.findOneAndUpdate(
            { _id: req.params.id, userId: req.session.userId },
            update,
            { new: true },
        );
        if (!trade) {
            removeScreenshotFiles([saved]);
            return res.status(404).json({ ok: false, error: 'Entry not found.' });
        }
        res.json({ ok: true, trade: withDerived(trade) });
    } catch (error) {
        res.status(400).json({ ok: false, error: error.message });
    }
});

router.put('/:id', async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ ok: false, error: 'Entry not found.' });
        const payload = buildPayload(req.body || {}, { partial: true });
        let shot = null;
        if (req.body?.screenshotDataUrl) {
            const saved = saveDataUrlImage(req.body.screenshotDataUrl);
            if (!saved) return res.status(400).json({ ok: false, error: 'Screenshot could not be read. Use a PNG, JPG or WebP image under 3 MB.' });
            const kind = ['entry', 'exit', 'manual'].includes(req.body.screenshotKind) ? req.body.screenshotKind : 'manual';
            shot = {
                id: saved.id,
                url: saved.url,
                kind,
                caption: cleanString(req.body.caption ?? req.body.screenshotCaption, 200),
                takenAt: new Date(),
            };
        }
        const update = {};
        if (Object.keys(payload).length) update.$set = payload;
        if (shot) update.$push = { screenshots: shot };
        if (!Object.keys(update).length) {
            const existing = await JournalTrade.findOne({ _id: req.params.id, userId: req.session.userId }).lean();
            if (!existing) return res.status(404).json({ ok: false, error: 'Entry not found.' });
            return res.json({ ok: true, trade: withDerived(existing) });
        }
        const trade = await JournalTrade.findOneAndUpdate(
            { _id: req.params.id, userId: req.session.userId },
            update,
            { new: true, runValidators: true },
        );
        if (!trade) {
            if (shot) removeScreenshotFiles([shot]);
            return res.status(404).json({ ok: false, error: 'Entry not found.' });
        }
        res.json({ ok: true, trade: withDerived(trade) });
    } catch (error) {
        res.status(400).json({ ok: false, error: error.message });
    }
});

router.delete('/:id/screenshot/:shotId', async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ ok: false, error: 'Entry not found.' });
        const trade = await JournalTrade.findOne({ _id: req.params.id, userId: req.session.userId });
        if (!trade) return res.status(404).json({ ok: false, error: 'Entry not found.' });
        const shot = trade.screenshots.find((s) => String(s.id) === String(req.params.shotId));
        if (shot) {
            removeScreenshotFiles([shot]);
            trade.screenshots = trade.screenshots.filter((s) => String(s.id) !== String(req.params.shotId));
            // Deleting an auto-drawn chart means "I don't want this picture":
            // remember it so the page does not redraw it on the next load.
            if (trade.source !== 'manual' && ['entry', 'exit'].includes(shot.kind)) {
                trade.dismissedCharts = [...new Set([...(trade.dismissedCharts || []), shot.kind])];
            }
            await trade.save();
        }
        res.json({ ok: true, trade: withDerived(trade) });
    } catch (error) {
        res.status(500).json({ ok: false, error: error.message });
    }
});

router.delete('/:id', async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ ok: false, error: 'Entry not found.' });
        const trade = await JournalTrade.findOneAndDelete({ _id: req.params.id, userId: req.session.userId });
        if (!trade) return res.status(404).json({ ok: false, error: 'Entry not found.' });
        removeScreenshotFiles(trade.screenshots);
        // A deleted bot trade must stay deleted: otherwise the next sync pass
        // would mirror the same BotTrade back in.
        if (trade.source === 'bot' && trade.botTradeId) {
            await JournalDismissal.updateOne(
                { userId: req.session.userId, kind: 'bot', refId: trade.botTradeId },
                { $setOnInsert: { userId: req.session.userId, kind: 'bot', refId: trade.botTradeId } },
                { upsert: true },
            ).catch(() => {});
        }
        res.json({ ok: true });
    } catch (error) {
        res.status(500).json({ ok: false, error: error.message });
    }
});

module.exports = router;
