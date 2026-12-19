'use strict';

const express = require('express');
const router = express.Router();
const {
    EconomicEvent, CalendarAlertSent, Settings, User,
    TokenUnlock, NewsItem, CalendarJobStatus, AppSettings,
} = require('./models');
const { sendDiscordAlert } = require('./discordNotifier');
const { sendTelegramMessage } = require('./telegramNotifier');
const config = require('./utils/calendarConfig');
const unlockSync = require('./unlockSync');
const newsSync = require('./newsSync');
const macroSchedule = require('./macroSchedule');

const EVENT_TYPES = ['token_unlock', 'macro', 'exchange', 'network_upgrade', 'etf_regulatory', 'expiry', 'governance'];
const IMPACTS = ['low', 'medium', 'high'];
const TYPE_LABELS = {
    token_unlock: 'Token Unlock',
    macro: 'Macro',
    exchange: 'Exchange',
    network_upgrade: 'Network Upgrade',
    etf_regulatory: 'ETF / Regulatory',
    expiry: 'Expiry',
    governance: 'Governance',
};

function baseCoin(value) {
    let v = String(value || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (v.endsWith('USDT') && v.length > 4) v = v.slice(0, -4);
    return v;
}

function normalizeCoins(input) {
    const list = Array.isArray(input)
        ? input
        : String(input || '').split(/[,\s]+/);
    return [...new Set(list.map(baseCoin).filter((c) => c.length >= 2 && c.length <= 15))];
}

function eventAffectsBase(event, base) {
    if (!base) return false;
    const coins = Array.isArray(event.coins) ? event.coins : [];
    if (!coins.length) return true; // market-wide event
    return coins.some((c) => baseCoin(c) === base);
}

function eventAffectsSymbol(event, symbol) {
    return eventAffectsBase(event, baseCoin(symbol));
}

function parseDate(value) {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
}

function normalizeEventBody(body = {}, { partial = false } = {}) {
    const out = {};
    const has = (key) => Object.prototype.hasOwnProperty.call(body, key);

    if (has('title') || !partial) {
        const title = String(body.title || '').trim();
        if (!title) return { error: 'Event title is required.' };
        if (title.length > 180) return { error: 'Event title is too long (180 characters max).' };
        out.title = title;
    }
    if (has('type') || !partial) {
        const type = String(body.type || '').trim();
        if (!EVENT_TYPES.includes(type)) return { error: `Event type must be one of: ${EVENT_TYPES.join(', ')}.` };
        out.type = type;
    }
    if (has('impact') || !partial) {
        const impact = String(body.impact || 'medium').trim().toLowerCase();
        if (!IMPACTS.includes(impact)) return { error: 'Impact must be low, medium or high.' };
        out.impact = impact;
    }
    if (has('startsAt') || !partial) {
        const startsAt = parseDate(body.startsAt);
        if (!startsAt) return { error: 'A valid start date/time is required.' };
        out.startsAt = startsAt;
    }
    if (has('endsAt')) {
        if (body.endsAt === null || body.endsAt === '') out.endsAt = null;
        else {
            const endsAt = parseDate(body.endsAt);
            if (!endsAt) return { error: 'End date/time is invalid.' };
            out.endsAt = endsAt;
        }
    }
    if (has('allDay')) out.allDay = Boolean(body.allDay);
    if (has('coins')) out.coins = normalizeCoins(body.coins);
    if (has('description')) out.description = String(body.description || '').trim().slice(0, 2000);
    if (has('volatilityNote')) out.volatilityNote = String(body.volatilityNote || '').trim().slice(0, 500);
    if (has('details')) {
        const details = body.details && typeof body.details === 'object' && !Array.isArray(body.details) ? body.details : {};
        const cleaned = {};
        for (const [k, v] of Object.entries(details)) {
            if (v === undefined || v === null || v === '') continue;
            if (Array.isArray(v)) {
                const arr = v.map((x) => String(x || '').trim()).filter(Boolean);
                if (arr.length) cleaned[k] = arr;
            } else if (typeof v === 'object') {
                cleaned[k] = v;
            } else {
                cleaned[k] = String(v).trim();
            }
        }
        out.details = cleaned;
    }
    if (has('source')) out.source = String(body.source || 'manual').trim().slice(0, 80) || 'manual';
    if (has('sourceUrl')) out.sourceUrl = String(body.sourceUrl || '').trim().slice(0, 500);
    if (has('isActive')) out.isActive = Boolean(body.isActive);
    return { data: out };
}

function publicEvent(doc) {
    const e = typeof doc.toObject === 'function' ? doc.toObject() : doc;
    const start = e.startsAt ? new Date(e.startsAt).getTime() : null;
    const end = e.endsAt ? new Date(e.endsAt).getTime() : null;
    const now = Date.now();
    return {
        id: String(e._id),
        _id: String(e._id),
        title: e.title,
        type: e.type,
        typeLabel: TYPE_LABELS[e.type] || e.type,
        impact: e.impact,
        startsAt: e.startsAt,
        endsAt: e.endsAt || null,
        allDay: Boolean(e.allDay),
        coins: Array.isArray(e.coins) ? e.coins : [],
        description: e.description || '',
        volatilityNote: e.volatilityNote || '',
        details: e.details || {},
        source: e.source || 'manual',
        sourceUrl: e.sourceUrl || '',
        isActive: e.isActive !== false,
        timeUntilMs: start != null ? start - now : null,
        isOngoing: Boolean(start != null && end != null && start <= now && end >= now),
        createdAt: e.createdAt,
        updatedAt: e.updatedAt,
    };
}

async function requireAdmin(req, res, next) {
    try {
        if (!req.session?.userId) return res.status(401).json({ ok: false, error: 'Not authenticated.' });
        const user = await User.findById(req.session.userId).select('role').lean();
        if (!user || user.role !== 'admin') return res.status(403).json({ ok: false, error: 'Admin access required.' });
        return next();
    } catch (e) {
        return res.status(500).json({ ok: false, error: e.message });
    }
}

// ── Shared in-memory response cache (default 5 min) ────────────────────
const responseCache = new Map();
const NEWS_PAGE_SIZE = 20;

function clearResponseCache() {
    responseCache.clear();
}

async function cachedQuery(key, loader, ttlMs = config.CACHE_TTL_MS) {
    const hit = responseCache.get(key);
    if (hit && Date.now() - hit.at < ttlMs) return { data: hit.data, hit: true };
    const data = await loader();
    responseCache.set(key, { at: Date.now(), data });
    if (responseCache.size > 300) {
        const oldest = responseCache.keys().next().value;
        responseCache.delete(oldest);
    }
    return { data, hit: false };
}

function sendCacheHeaders(res, hit, maxAge = 300) {
    res.set('Cache-Control', `private, max-age=${maxAge}`);
    res.set('X-Cache', hit ? 'HIT' : 'MISS');
}

function formatTokenAmount(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return '0';
    return n.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

// Normalized TokenUnlock row (internal /api/calendar/unlocks + calendar merge).
function unlockToPublic(doc) {
    const impact = config.classifyUnlockImpact(doc.pct_of_supply);
    const allocations = Array.isArray(doc.allocation_breakdown) ? doc.allocation_breakdown : [];
    return {
        id: String(doc._id),
        _id: String(doc._id),
        external_id: doc.external_id,
        symbol: doc.symbol,
        name: doc.name,
        protocolSlug: doc.protocol_slug,
        unlock_date: doc.unlock_date,
        unlockDate: doc.unlock_date,
        amount_tokens: doc.amount_tokens,
        amountTokens: doc.amount_tokens,
        usd_value: doc.usd_value,
        usdValue: doc.usd_value,
        pct_of_supply: doc.pct_of_supply,
        pctOfSupply: doc.pct_of_supply,
        unlock_type: doc.unlock_type,
        unlockType: doc.unlock_type,
        allocation_breakdown: allocations,
        allocationBreakdown: allocations,
        price_usd: doc.price_usd,
        source: doc.source || 'defillama',
        source_url: doc.source_url || '',
        sourceUrl: doc.source_url || '',
        fetched_at: doc.fetched_at,
        fetchedAt: doc.fetched_at,
        impact,
    };
}

function tokenUnlockToEvent(doc) {
    const u = unlockToPublic(doc);
    const amountText = `${formatTokenAmount(u.amountTokens)} ${u.symbol}`.trim();
    // Keep up to 4 significant decimals (0.0137%, not a rounded 0.01%) so the
    // description agrees with the "% of circulating" detail shown in the card.
    const pctText = u.pctOfSupply != null && Number.isFinite(Number(u.pctOfSupply))
        ? ` (${String(Number(Number(u.pctOfSupply).toFixed(4)))}% of supply)`
        : '';
    return {
        id: `unlock:${u._id}`,
        _id: `unlock:${u._id}`,
        title: `${u.name} Token Unlock`,
        type: 'token_unlock',
        typeLabel: TYPE_LABELS.token_unlock,
        impact: u.impact,
        startsAt: u.unlockDate,
        endsAt: null,
        allDay: false,
        coins: u.symbol ? [String(u.symbol).toUpperCase()] : [],
        description: `Scheduled ${u.unlockType} token unlock of ${amountText}${pctText}.`,
        volatilityNote: '',
        details: {
            project: u.name,
            unlockAmount: amountText,
            percentOfCirculating: u.pctOfSupply,
            exchanges: [],
            unlockType: u.unlockType,
            allocationBreakdown: u.allocationBreakdown,
        },
        source: u.source,
        sourceUrl: u.sourceUrl || (u.protocolSlug ? `https://defillama.com/unlocks/${u.protocolSlug}` : ''),
        isActive: true,
        isUnlock: true,
        timeUntilMs: u.unlockDate ? new Date(u.unlockDate).getTime() - Date.now() : null,
        isOngoing: false,
        // The full normalized unlock row is available from GET /api/calendar/unlocks;
        // keeping a second copy inside every event doubled the /events payload.
        createdAt: doc.createdAt,
        updatedAt: doc.updatedAt,
    };
}

async function queryUnlockEvents(from, to) {
    const query = {};
    if (from || to) {
        query.unlock_date = {};
        if (from) query.unlock_date.$gte = from;
        if (to) query.unlock_date.$lte = to;
    }
    const docs = await TokenUnlock.find(query).sort({ unlock_date: 1 }).limit(1000).lean();
    return docs.map(tokenUnlockToEvent);
}

// ── User endpoints (mounted after requireActiveAuth) ───────────────────

// GET /api/calendar/events?from=&to=&type=&impact=&symbol=
// Merges manually/admin-curated EconomicEvent rows with normalized DefiLlama
// token unlock rows (read from our own DB only).
router.get('/events', async (req, res) => {
    try {
        const now = Date.now();
        let from = parseDate(req.query.from);
        let to = parseDate(req.query.to);
        if (!from && !to) {
            from = new Date(now - 180 * 86400000);
            to = new Date(now + 365 * 86400000);
        }
        const query = { isActive: true };
        if (from || to) {
            query.startsAt = {};
            if (from) query.startsAt.$gte = from;
            if (to) query.startsAt.$lte = to;
        }
        if (req.query.type && EVENT_TYPES.includes(String(req.query.type))) query.type = String(req.query.type);
        if (req.query.impact && IMPACTS.includes(String(req.query.impact))) query.impact = String(req.query.impact);
        const docs = await EconomicEvent.find(query).sort({ startsAt: 1 }).limit(1000).lean();
        let events = docs.map(publicEvent);
        const includeUnlocks = !req.query.type || req.query.type === 'token_unlock';
        if (includeUnlocks) {
            let unlockEvents = await queryUnlockEvents(from, to);
            if (req.query.impact && IMPACTS.includes(String(req.query.impact))) {
                unlockEvents = unlockEvents.filter((ev) => ev.impact === req.query.impact);
            }
            events = events.concat(unlockEvents);
        }
        if (req.query.symbol) {
            const base = baseCoin(req.query.symbol);
            events = events.filter((ev) => !ev.coins?.length || ev.coins.some((c) => baseCoin(c) === base));
        }
        events.sort((a, b) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime());
        res.json({
            ok: true,
            events: events.slice(0, 2000),
            types: EVENT_TYPES,
            impacts: IMPACTS,
            thresholds: config.UNLOCK_IMPACT_THRESHOLDS,
        });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// GET /api/calendar/upcoming?hours=24&symbols=BTCUSDT,ETHUSDT
// Scanner badges + compact consumers, including derived unlock events.
router.get('/upcoming', async (req, res) => {
    try {
        const hours = Math.min(720, Math.max(1, Number(req.query.hours) || 24));
        const now = Date.now();
        const from = new Date(now - 30 * 60000);
        const to = new Date(now + hours * 3600000);
        const symbols = String(req.query.symbols || '')
            .split(',')
            .map(baseCoin)
            .filter(Boolean);
        const docs = await EconomicEvent.find({
            isActive: true,
            startsAt: { $gte: from, $lte: to },
        }).sort({ startsAt: 1 }).limit(500).lean();
        const unlockEvents = await TokenUnlock.find({
            unlock_date: { $gte: from, $lte: to },
        }).sort({ unlock_date: 1 }).limit(500).lean();
        const events = [...docs.map(publicEvent), ...unlockEvents.map(tokenUnlockToEvent)]
            .filter((ev) => {
                if (!symbols.length) return true;
                if (!ev.coins.length) return true;
                return ev.coins.some((c) => symbols.includes(baseCoin(c)));
            })
            .sort((a, b) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime());
        res.json({ ok: true, windowHours: hours, events });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// GET /api/calendar/blackout-check?symbol=BTCUSDT&beforeMinutes=30&afterMinutes=15
// Structured feed for the future News/Event Blackout Auto-Pause bot feature.
router.get('/blackout-check', async (req, res) => {
    try {
        const symbol = baseCoin(req.query.symbol);
        const beforeMinutes = Math.min(1440, Math.max(1, Number(req.query.beforeMinutes) || 30));
        const afterMinutes = Math.min(1440, Math.max(0, Number(req.query.afterMinutes) || 15));
        const now = Date.now();
        const from = new Date(now - afterMinutes * 60000);
        const to = new Date(now + beforeMinutes * 60000);
        const docs = await EconomicEvent.find({
            isActive: true,
            startsAt: { $gte: from, $lte: to },
        }).sort({ startsAt: 1 }).lean();
        const unlockDocs = await TokenUnlock.find({
            unlock_date: { $gte: from, $lte: to },
        }).sort({ unlock_date: 1 }).lean();
        const events = [...docs.map(publicEvent), ...unlockDocs.map(tokenUnlockToEvent)]
            .filter((ev) => {
                if (!symbol) return true;
                return !ev.coins.length || ev.coins.some((c) => baseCoin(c) === symbol);
            })
            .sort((a, b) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime());
        const active = events.filter((ev) => {
            const s = new Date(ev.startsAt).getTime();
            return s <= now && (!ev.endsAt || new Date(ev.endsAt).getTime() >= now);
        });
        res.json({
            ok: true,
            symbol: symbol || null,
            queriedAt: new Date(now).toISOString(),
            window: { beforeMinutes, afterMinutes },
            isBlackout: events.some((ev) => ev.impact === 'high'),
            active,
            upcoming: events,
        });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// GET /api/calendar/unlocks?from=&to=&impact=
// Reads ONLY our normalized TokenUnlock collection (never DefiLlama directly).
router.get('/unlocks', async (req, res) => {
    try {
        const now = Date.now();
        const from = parseDate(req.query.from) || new Date(now - 30 * 86400000);
        const to = parseDate(req.query.to) || new Date(now + 180 * 86400000);
        const impactRaw = String(req.query.impact || '').toLowerCase();
        const impact = IMPACTS.includes(impactRaw) ? impactRaw : '';
        const cacheKey = `unlocks:${from.toISOString()}:${to.toISOString()}:${impact}`;
        const { data, hit } = await cachedQuery(cacheKey, async () => {
            const docs = await TokenUnlock.find({
                unlock_date: { $gte: from, $lte: to },
            }).sort({ unlock_date: 1 }).limit(2000).lean();
            let rows = docs.map(unlockToPublic);
            if (impact) rows = rows.filter((row) => row.impact === impact);
            return rows;
        });
        sendCacheHeaders(res, hit);
        res.json({
            ok: true,
            from,
            to,
            impact: impact || 'all',
            thresholds: config.UNLOCK_IMPACT_THRESHOLDS,
            count: data.length,
            unlocks: data,
        });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// GET /api/calendar/news?filter=&coin=&page=
// Reads ONLY our normalized NewsItem collection (never CryptoPanic directly).
router.get('/news', async (req, res) => {
    try {
        const filterRaw = String(req.query.filter || 'latest').toLowerCase();
        const filter = config.NEWS_FILTERS.includes(filterRaw) ? filterRaw : 'latest';
        const coin = baseCoin(req.query.coin);
        const page = Math.max(1, Math.min(500, Number(req.query.page) || 1));
        const pageSize = Math.max(1, Math.min(50, Number(req.query.pageSize) || NEWS_PAGE_SIZE));
        const cacheKey = `news:${filter}:${coin}:${page}:${pageSize}`;
        const { data, hit } = await cachedQuery(cacheKey, async () => {
            const query = {};
            if (filter !== 'latest') query.category_filter = filter;
            if (coin) query.coins = coin;
            const docs = await NewsItem.find(query).sort({ published_at: -1 }).limit(1200).lean();
            const seen = new Set();
            const uniqueItems = [];
            for (const doc of docs) {
                if (seen.has(doc.external_id)) continue;
                seen.add(doc.external_id);
                uniqueItems.push({
                    id: `${doc.external_id}:${doc.category_filter}`,
                    external_id: doc.external_id,
                    headline: doc.headline,
                    source_title: doc.source_title,
                    source_domain: doc.source_domain,
                    source_url: doc.source_url,
                    coins: doc.coins || [],
                    sentiment_votes: doc.sentiment_votes || {},
                    sentiment: newsSync.deriveSentiment(doc.sentiment_votes),
                    published_at: doc.published_at,
                    category_filter: doc.category_filter,
                });
            }
            const allCoins = await NewsItem.distinct('coins');
            const availableCoins = [...new Set(allCoins.map((c) => String(c).toUpperCase()).filter(Boolean))].sort();
            const total = uniqueItems.length;
            const offset = (page - 1) * pageSize;
            return {
                items: uniqueItems.slice(offset, offset + pageSize),
                total,
                page,
                pageSize,
                hasMore: offset + pageSize < total,
                availableCoins,
            };
        });
        sendCacheHeaders(res, hit);
        res.json({
            ok: true,
            ...data,
            filter,
            coin: coin || '',
            configured: Boolean(newsSync.getApiKey()),
        });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

async function alertSettingsPayload(userId) {
    const settings = await Settings.findOne({ userId }).lean();
    const ca = settings?.calendarAlerts || {};
    const impacts = Array.isArray(ca.impacts) && ca.impacts.length ? ca.impacts.filter((i) => IMPACTS.includes(i)) : ['high'];
    return {
        enabled: Boolean(ca.enabled),
        windowHours: Number(ca.windowHours) > 0 ? Number(ca.windowHours) : 24,
        impacts: impacts.length ? impacts : ['high'],
        discordConfigured: Boolean(settings?.discord?.webhookUrl),
        telegramConfigured: Boolean(settings?.telegram?.chatId),
    };
}

// GET /api/calendar/alert-settings
router.get('/alert-settings', async (req, res) => {
    try {
        res.json({ ok: true, ...(await alertSettingsPayload(req.session.userId)) });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// POST /api/calendar/alert-settings
router.post('/alert-settings', async (req, res) => {
    try {
        const userId = req.session.userId;
        const body = req.body || {};
        const current = (await Settings.findOne({ userId }).select('calendarAlerts').lean())?.calendarAlerts || {};
        const windowHours = body.windowHours !== undefined
            ? Math.min(168, Math.max(1, Math.round(Number(body.windowHours) || 24)))
            : (Number(current.windowHours) > 0 ? Number(current.windowHours) : 24);
        const rawImpacts = body.impacts !== undefined
            ? body.impacts
            : (Array.isArray(current.impacts) && current.impacts.length ? current.impacts : ['high']);
        const impacts = (Array.isArray(rawImpacts) ? rawImpacts : ['high'])
            .filter((i) => IMPACTS.includes(i));
        const payload = {
            enabled: body.enabled !== undefined ? Boolean(body.enabled) : Boolean(current.enabled),
            windowHours,
            impacts: impacts.length ? [...new Set(impacts)] : ['high'],
        };
        await Settings.findOneAndUpdate(
            { userId },
            { $set: { calendarAlerts: payload } },
            { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
        );
        res.json({ ok: true, ...(await alertSettingsPayload(userId)) });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// ── Admin endpoints (manual curation until automated feeds are added) ──

router.get('/admin/events', requireAdmin, async (req, res) => {
    try {
        const docs = await EconomicEvent.find({}).sort({ startsAt: -1 }).limit(1000).lean();
        res.json({ ok: true, events: docs.map(publicEvent) });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

router.post('/admin/events', requireAdmin, async (req, res) => {
    try {
        const { data, error } = normalizeEventBody(req.body || {}, { partial: false });
        if (error) return res.status(400).json({ ok: false, error });
        if (data.startsAt && data.endsAt && data.endsAt < data.startsAt) {
            return res.status(400).json({ ok: false, error: 'End time must be after the start time.' });
        }
        const doc = await EconomicEvent.create({
            ...data,
            coins: data.coins || [],
            source: data.source || 'manual',
            createdBy: String(req.session.userId || ''),
        });
        res.json({ ok: true, event: publicEvent(doc) });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

router.put('/admin/events/:id', requireAdmin, async (req, res) => {
    try {
        const doc = await EconomicEvent.findById(req.params.id);
        if (!doc) return res.status(404).json({ ok: false, error: 'Event not found.' });
        const { data, error } = normalizeEventBody(req.body || {}, { partial: true });
        if (error) return res.status(400).json({ ok: false, error });
        Object.assign(doc, data);
        if (doc.startsAt && doc.endsAt && doc.endsAt < doc.startsAt) {
            return res.status(400).json({ ok: false, error: 'End time must be after the start time.' });
        }
        await doc.save();
        res.json({ ok: true, event: publicEvent(doc) });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

router.delete('/admin/events/:id', requireAdmin, async (req, res) => {
    try {
        const removed = await EconomicEvent.findByIdAndDelete(req.params.id);
        if (!removed) return res.status(404).json({ ok: false, error: 'Event not found.' });
        res.json({ ok: true });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// ── Admin job status + manual triggers ─────────────────────────────────

router.get('/admin/sync-status', requireAdmin, async (req, res) => {
    try {
        const [unlocksStatus, newsStatus, unlockCount, newsCount, latestUnlock, macroFlag] = await Promise.all([
            CalendarJobStatus.findOne({ key: 'unlocks' }).lean(),
            CalendarJobStatus.findOne({ key: 'news' }).lean(),
            TokenUnlock.estimatedDocumentCount(),
            NewsItem.estimatedDocumentCount(),
            TokenUnlock.findOne({}).sort({ fetched_at: -1 }).select('fetched_at').lean(),
            AppSettings.findOne({ key: 'macroScheduleSeedVersion' }).lean(),
        ]);
        res.json({
            ok: true,
            unlocks: unlocksStatus || null,
            news: newsStatus || null,
            counts: { unlocks: unlockCount, news: newsCount },
            latestUnlockFetchedAt: latestUnlock?.fetched_at || null,
            cryptopanConfigured: Boolean(newsSync.getApiKey()),
            macroSeedVersion: macroFlag?.value || '',
            config: {
                thresholds: config.UNLOCK_IMPACT_THRESHOLDS,
                trackedSlugs: config.getTrackedUnlockSlugs(),
                intervals: {
                    unlocksMs: config.UNLOCK_SYNC_INTERVAL_MS,
                    newsMs: config.NEWS_SYNC_INTERVAL_MS,
                },
            },
        });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

router.post('/admin/sync/unlocks', requireAdmin, async (req, res) => {
    try {
        const result = await unlockSync.runUnlockSync();
        clearResponseCache();
        res.json({ ok: Boolean(result.ok), result });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

router.post('/admin/sync/news', requireAdmin, async (req, res) => {
    try {
        const result = await newsSync.runNewsSync();
        clearResponseCache();
        res.json({ ok: Boolean(result.ok), result });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

router.post('/admin/seed-macro', requireAdmin, async (req, res) => {
    try {
        const result = await macroSchedule.seedMacroSchedule({ force: Boolean(req.body?.force) });
        clearResponseCache();
        res.json({ ok: Boolean(result.ok), result });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// ── Discord / Telegram alert checker ───────────────────────────────────

function escapeHtml(value) {
    return String(value || '')
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function formatEventTime(date, timeZone) {
    try {
        return new Intl.DateTimeFormat('en-US', {
            weekday: 'short', month: 'short', day: 'numeric',
            hour: '2-digit', minute: '2-digit', timeZone: timeZone || 'UTC', timeZoneName: 'short',
        }).format(date);
    } catch (_) {
        return new Date(date).toISOString();
    }
}

const IMPACT_COLORS = { high: 0xff6b8a, medium: 0xffc76b, low: 0x3ddfa4 };

async function checkCalendarAlerts() {
    const now = Date.now();
    const windowFrom = new Date(now - 15 * 60000);
    const windowTo = new Date(now + 168 * 3600000);
    const docs = await EconomicEvent.find({
        isActive: true,
        startsAt: { $gte: windowFrom, $lte: windowTo },
    }).sort({ startsAt: 1 }).limit(300).lean();
    const unlockDocs = await TokenUnlock.find({
        unlock_date: { $gte: windowFrom, $lte: windowTo },
    }).sort({ unlock_date: 1 }).limit(300).lean();
    const combinedDocs = [
        ...docs,
        ...unlockDocs.map((doc) => {
            const ev = tokenUnlockToEvent(doc);
            return { ...ev, _id: ev.id, startsAt: new Date(ev.startsAt) };
        }),
    ].sort((a, b) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime());
    if (!combinedDocs.length) return { sent: 0 };

    const settingsList = await Settings.find({ 'calendarAlerts.enabled': true }).lean();
    if (!settingsList.length) return { sent: 0 };

    let sent = 0;
    for (const settings of settingsList) {
        const ca = settings.calendarAlerts || {};
        const windowMs = Math.min(168, Math.max(1, Number(ca.windowHours) || 24)) * 3600000;
        const impacts = Array.isArray(ca.impacts) && ca.impacts.length ? ca.impacts : ['high'];
        const discordUrl = settings.discord?.webhookUrl || '';
        const telegramChat = settings.telegram?.chatId || '';
        if (!discordUrl && !telegramChat) continue;

        for (const event of combinedDocs) {
            const startMs = new Date(event.startsAt).getTime();
            const msUntil = startMs - now;
            if (msUntil < -15 * 60000 || msUntil > windowMs) continue;
            if (!impacts.includes(event.impact)) continue;
            const coins = Array.isArray(event.coins) ? event.coins : [];
            const eventId = String(event._id);
            try {
                await CalendarAlertSent.create({ userId: settings.userId, eventId });
            } catch (_) {
                continue; // already alerted for this user/event
            }
            const timeZone = settings.clockTimezone || 'UTC';
            const when = formatEventTime(new Date(event.startsAt), timeZone);
            const typeLabel = TYPE_LABELS[event.type] || event.type;
            const impactLabel = String(event.impact || 'medium').toUpperCase();
            const coinLabel = coins.length ? coins.join(', ') : 'Market-wide';
            const details = event.details || {};
            const unlockBits = [];
            if (event.type === 'token_unlock') {
                if (details.project) unlockBits.push(`Project: ${details.project}`);
                if (details.unlockAmount) unlockBits.push(`Unlock: ${details.unlockAmount}`);
                if (details.percentOfCirculating) unlockBits.push(`${details.percentOfCirculating}% of circulating supply`);
                if (Array.isArray(details.exchanges) && details.exchanges.length) unlockBits.push(`Listed on: ${details.exchanges.join(', ')}`);
                else if (details.exchanges) unlockBits.push(`Listed on: ${details.exchanges}`);
            }
            const extra = unlockBits.join('\n');
            const description = [event.description, extra, event.volatilityNote].filter(Boolean).join('\n\n');

            if (discordUrl) {
                try {
                    await sendDiscordAlert(discordUrl, {
                        title: `📅 ${impactLabel} IMPACT · ${typeLabel}`,
                        description: `**${event.title}**`,
                        color: IMPACT_COLORS[event.impact] || 0x8b7cff,
                        fields: [
                            { name: 'When', value: when, inline: true },
                            { name: 'Affected coins', value: coinLabel, inline: true },
                            ...(description ? [{ name: 'Details', value: description.slice(0, 1000) }] : []),
                        ],
                        footer: { text: 'Scanr Economic Calendar' },
                        timestamp: new Date().toISOString(),
                    });
                } catch (_) { /* notifier already logs */ }
            }
            if (telegramChat) {
                try {
                    const lines = [
                        `📅 <b>${escapeHtml(impactLabel)} IMPACT — ${escapeHtml(typeLabel)}</b>`,
                        `<b>${escapeHtml(event.title)}</b>`,
                        `When: ${escapeHtml(when)}`,
                        `Coins: ${escapeHtml(coinLabel)}`,
                    ];
                    if (description) lines.push(escapeHtml(description.slice(0, 1200)));
                    lines.push('<i>Scanr Economic Calendar</i>');
                    await sendTelegramMessage(settings.telegram?.botToken || '', telegramChat, lines.join('\n'));
                } catch (_) { /* notifier already logs */ }
            }
            sent += 1;
        }
    }
    return { sent };
}

module.exports = router;
module.exports.checkCalendarAlerts = checkCalendarAlerts;
module.exports.EVENT_TYPES = EVENT_TYPES;
module.exports.normalizeCoins = normalizeCoins;
module.exports.publicEvent = publicEvent;
module.exports.clearResponseCache = clearResponseCache;
module.exports.tokenUnlockToEvent = tokenUnlockToEvent;
