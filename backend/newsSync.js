'use strict';

/**
 * CryptoPanic News pipeline (server-side only).
 *
 * Scheduled job polls CryptoPanic's free API using the native filter params
 * (rising, hot, bullish, bearish, important + latest) and upserts normalized
 * rows into NewsItem. API token comes from CRYPTOPANIC_API_KEY and is never
 * exposed to the browser. The frontend reads only /api/calendar/news.
 *
 * "Powered by CryptoPanic" attribution is required by CryptoPanic's terms and
 * is rendered at the top of the News tab.
 */

const { NewsItem, CalendarJobStatus } = require('./models');
const config = require('./utils/calendarConfig');

const MAX_ROWS = 4000;
let running = false;
let intervalTimer = null;

function getApiKey() {
    return String(process.env.CRYPTOPANIC_API_KEY || '').trim();
}

function round(n, d = 2) {
    const num = Number(n);
    if (!Number.isFinite(num)) return null;
    const f = 10 ** d;
    return Math.round(num * f) / f;
}

function hostFromUrl(url) {
    try {
        return new URL(url).hostname.replace(/^www\./, '');
    } catch (_) {
        return '';
    }
}

function deriveSentiment(votes) {
    const v = votes || {};
    const bullish = Number(v.bullish) || 0;
    const bearish = Number(v.bearish) || 0;
    if (bullish > bearish) return 'bullish';
    if (bearish > bullish) return 'bearish';
    return 'neutral';
}

function normalizePost(post, categoryFilter, nowDate) {
    if (!post || typeof post !== 'object') return null;
    const headline = String(post.title || post.headline || '').trim();
    if (!headline) return null;
    const url = String(post.original_url || post.url || post.source?.url || '').trim();
    const domain = String(
        post.source?.domain
        || post.domain
        || hostFromUrl(url)
        || 'cryptopanic.com',
    ).toLowerCase().replace(/^www\./, '');
    const sourceTitle = String(post.source?.title || post.source?.name || domain || 'CryptoPanic').trim();
    const votesRaw = post.votes && typeof post.votes === 'object' ? post.votes : {};
    const pick = (primary, fallback) => {
        const raw = votesRaw[primary] !== undefined ? votesRaw[primary] : votesRaw[fallback];
        const n = Number(raw);
        return Number.isFinite(n) ? n : 0;
    };
    const sentiment_votes = {
        bullish: pick('bullish', 'positive'),
        bearish: pick('bearish', 'negative'),
        important: pick('important', 'important'),
        liked: Number(votesRaw.liked) || 0,
        disliked: Number(votesRaw.disliked) || 0,
        lol: Number(votesRaw.lol) || 0,
        comments: Number(votesRaw.comments) || 0,
    };
    const rawCoins = Array.isArray(post.currencies)
        ? post.currencies.map((c) => String(c?.code || c?.symbol || c || '').trim().toUpperCase())
        : [];
    const coins = [...new Set(rawCoins.filter((c) => /^[A-Z0-9]{2,15}$/.test(c)))].slice(0, 12);
    const externalId = String(
        post.id != null
            ? `cp:${post.id}`
            : `cp:${post.slug || `${domain}:${headline.slice(0, 80)}`}`,
    ).slice(0, 240);
    const published = new Date(post.published_at || post.created_at || nowDate);
    if (Number.isNaN(published.getTime())) return null;
    return {
        external_id: externalId,
        headline: headline.slice(0, 600),
        source_title: sourceTitle.slice(0, 120),
        source_domain: domain.slice(0, 120),
        source_url: url.slice(0, 800),
        coins,
        sentiment_votes,
        published_at: published,
        category_filter: categoryFilter || 'latest',
        fetched_at: nowDate,
    };
}

async function fetchCryptoPanicPage(token, filter) {
    const params = new URLSearchParams();
    params.set('auth_token', token);
    params.set('public', 'true');
    if (filter) params.set('filter', filter);
    const url = `${config.CRYPTOPANIC_API_BASE}?${params.toString()}`;
    const res = await fetch(url, {
        headers: { Accept: 'application/json', 'User-Agent': 'Scanr/1.0 (+economic-calendar)' },
        signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
        const text = await res.text().catch(() => '');
        const kind = text.trimStart().startsWith('<') ? 'non-JSON/blocked response' : text.slice(0, 120).replace(/\s+/g, ' ');
        throw new Error(`CryptoPanic HTTP ${res.status}${kind ? ` (${kind})` : ''}`);
    }
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('json')) throw new Error(`CryptoPanic returned ${contentType || 'unknown content-type'}`);
    const data = await res.json();
    return Array.isArray(data?.results) ? data.results : [];
}

async function setStatus(patch) {
    try {
        await CalendarJobStatus.findOneAndUpdate(
            { key: 'news' },
            { $set: patch },
            { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
        );
    } catch (e) {
        console.error('[NewsSync] could not persist job status:', e.message);
    }
}

async function runNewsSync() {
    if (running) return { ok: false, skipped: true, error: 'News sync already running.' };
    running = true;
    const started = Date.now();
    const now = new Date();
    const token = getApiKey();
    await setStatus({ lastRunAt: now });

    if (!token) {
        const msg = 'CRYPTOPANIC_API_KEY is not set in the server environment. Add your free CryptoPanic developer token to enable the News feed.';
        console.error(`[NewsSync] ${msg}`);
        await setStatus({ lastRunAt: now, lastError: msg, lastCount: 0, lastDurationMs: Date.now() - started, lastDetails: { configured: false } });
        running = false;
        return { ok: false, configured: false, error: msg, total: 0, failures: [] };
    }

    const groups = [null, ...config.NEWS_FILTERS];
    const failures = [];
    let total = 0;
    const insertedOps = [];

    try {
        for (const filter of groups) {
            try {
                const results = await fetchCryptoPanicPage(token, filter);
                const label = filter || 'latest';
                for (const post of results) {
                    const item = normalizePost(post, label, now);
                    if (item) insertedOps.push(item);
                }
            } catch (err) {
                failures.push({ filter: filter || 'latest', error: err.message });
                console.warn(`[NewsSync] filter "${filter || 'latest'}" failed: ${err.message}`);
            }
        }

        if (insertedOps.length) {
            // Deduplicate within this batch per (external_id, category_filter).
            const unique = new Map();
            for (const item of insertedOps) unique.set(`${item.external_id}|${item.category_filter}`, item);
            const ops = [...unique.values()].map((item) => ({
                updateOne: {
                    filter: { external_id: item.external_id, category_filter: item.category_filter },
                    update: { $set: item },
                    upsert: true,
                },
            }));
            await NewsItem.bulkWrite(ops, { ordered: false });
            total = unique.size;
            // Keep the table bounded: drop items older than 30 days.
            await NewsItem.deleteMany({ published_at: { $lt: new Date(now.getTime() - 30 * 86400000) } });
            const count = await NewsItem.estimatedDocumentCount();
            if (count > MAX_ROWS) {
                const old = await NewsItem.find({}).sort({ published_at: 1 }).limit(count - MAX_ROWS).select('_id').lean();
                if (old.length) await NewsItem.deleteMany({ _id: { $in: old.map((d) => d._id) } });
            }
        }

        const durationMs = Date.now() - started;
        const allFailed = failures.length >= groups.length;
        const errorText = failures.length
            ? `${failures.length}/${groups.length} CryptoPanic request(s) failed: ${failures.slice(0, 2).map((f) => `${f.filter} (${f.error})`).join('; ')}`
            : '';
        const ok = !allFailed && (total > 0 || failures.length < groups.length);
        if (!ok) console.error(`[NewsSync] run failed: ${errorText}`);
        else if (failures.length) console.warn(`[NewsSync] partial run: ${errorText}`);
        else console.log(`[NewsSync] synced ${total} news item(s) in ${durationMs}ms`);

        const patch = {
            lastRunAt: now,
            lastError: ok ? errorText : (errorText || 'CryptoPanic returned no items'),
            lastCount: total,
            lastDurationMs: durationMs,
            lastDetails: { configured: true, filters: groups.map((g) => g || 'latest'), failures: failures.slice(0, 10) },
        };
        if (ok) patch.lastSuccessAt = new Date();
        await setStatus(patch);
        return { ok, total, failures, durationMs, error: errorText || undefined };
    } catch (err) {
        console.error(`[NewsSync] job failed: ${err.message}`);
        await setStatus({ lastRunAt: now, lastError: err.message, lastDurationMs: Date.now() - started, lastDetails: { configured: true, failures } });
        return { ok: false, total, failures, error: err.message };
    } finally {
        running = false;
    }
}

function startNewsScheduler() {
    if (intervalTimer) return;
    const interval = config.NEWS_SYNC_INTERVAL_MS;
    const kickoff = async () => {
        try {
            const status = await CalendarJobStatus.findOne({ key: 'news' }).lean();
            const lastOk = status?.lastSuccessAt ? new Date(status.lastSuccessAt).getTime() : 0;
            const stale = !lastOk || (Date.now() - lastOk) >= interval;
            const count = await NewsItem.estimatedDocumentCount();
            if (stale || count === 0) await runNewsSync();
        } catch (err) {
            console.error('[NewsSync] startup run failed:', err.message);
        }
    };
    const kick = setTimeout(kickoff, 3500);
    if (kick.unref) kick.unref();
    intervalTimer = setInterval(() => {
        runNewsSync().catch((err) => console.error('[NewsSync] scheduled run failed:', err.message));
    }, interval);
    if (intervalTimer.unref) intervalTimer.unref();
}

module.exports = {
    runNewsSync,
    startNewsScheduler,
    normalizePost,
    deriveSentiment,
    getApiKey,
};
