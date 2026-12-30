'use strict';

/**
 * Free crypto news pipeline (server-side only).
 *
 * CryptoPanic's API is paid now, so Scanr pulls public RSS feeds instead:
 * Cointelegraph, Decrypt, CryptoSlate, Bitcoin Magazine, The Block and
 * BeInCrypto. No API key is needed. Items are normalized into NewsItem rows
 * (same shape the frontend already reads from /api/calendar/news).
 * Source feeds are refreshed every ~10 minutes and cached in MongoDB.
 */

const { NewsItem, CalendarJobStatus } = require('./models');
const notifications = require('./notifications');
const config = require('./utils/calendarConfig');

const MAX_ROWS = 4000;
let running = false;
let intervalTimer = null;

const FEEDS = [
    { slug: 'cointelegraph', title: 'Cointelegraph', domain: 'cointelegraph.com', url: 'https://cointelegraph.com/rss' },
    { slug: 'decrypt', title: 'Decrypt', domain: 'decrypt.co', url: 'https://decrypt.co/feed' },
    { slug: 'cryptoslate', title: 'CryptoSlate', domain: 'cryptoslate.com', url: 'https://cryptoslate.com/feed/' },
    { slug: 'bitcoinmagazine', title: 'Bitcoin Magazine', domain: 'bitcoinmagazine.com', url: 'https://bitcoinmagazine.com/feed' },
    { slug: 'theblock', title: 'The Block', domain: 'theblock.co', url: 'https://www.theblock.co/rss.xml' },
    { slug: 'beincrypto', title: 'BeInCrypto', domain: 'beincrypto.com', url: 'https://beincrypto.com/feed/' },
];

// Kept for routes/admin status: the RSS pipeline is always "configured".
function getApiKey() {
    return 'rss-feeds';
}

function decodeEntities(text) {
    return String(text || '')
        .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
        .replace(/&nbsp;/g, ' ')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#0?39;|&apos;/g, "'")
        .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
        .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)));
}

function stripHtml(value) {
    // Decode CDATA/entities first: RSS feeds often wrap titles in <![CDATA[…]]>.
    return decodeEntities(value).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function xmlTag(item, names) {
    for (const name of names) {
        const match = item.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)<\\/${name}>`, 'i'));
        if (match && match[1]) return match[1];
    }
    return '';
}

function extractLink(item) {
    // Atom-style <link href="…"/> or RSS <link>…</link>
    const attr = item.match(/<link\b[^>]*href=["']([^"']+)["'][^>]*\/?>/i);
    if (attr) return decodeEntities(attr[1]).trim();
    const raw = xmlTag(item, ['link', 'guid']);
    const text = decodeEntities(raw).trim();
    const href = text.match(/href=["']([^"']+)["']/i);
    if (href) return href[1];
    return text.replace(/^<!\[CDATA\[|\]\]>$/g, '').trim();
}

function extractImage(item) {
    const clean = (raw) => {
        let url = decodeEntities(String(raw || '')).trim();
        if (url.startsWith('//')) url = `https:${url}`;
        return /^https?:\/\//i.test(url) ? url.slice(0, 900) : '';
    };
    const isUsable = (url, type = '', medium = '') => {
        if (!url) return false;
        if (/video|audio/i.test(medium)) return false;
        if (type && !/^image\//i.test(type)) return false;
        if (!type && /\.(mp4|webm|mov|m4v|mp3|m4a|ogg)(\?|$)/i.test(url)) return false;
        return true;
    };
    // 1) MRSS media:content image
    let m; const mediaRe = /<media:content\b[^>]*>/gi;
    while ((m = mediaRe.exec(item))) {
        const tag = m[0];
        const url = clean(tag.match(/\burl=["']([^"']+)["']/i)?.[1]);
        const type = tag.match(/\btype=["']([^"']+)["']/i)?.[1] || '';
        const medium = tag.match(/\bmedium=["']([^"']+)["']/i)?.[1] || '';
        if (isUsable(url, type, medium)) return url;
    }
    // 2) MRSS media:thumbnail
    const thumbRe = /<media:thumbnail\b[^>]*>/gi;
    while ((m = thumbRe.exec(item))) {
        const url = clean(m[0].match(/\burl=["']([^"']+)["']/i)?.[1]);
        if (isUsable(url)) return url;
    }
    // 3) RSS enclosure image
    const encRe = /<enclosure\b[^>]*>/gi;
    while ((m = encRe.exec(item))) {
        const tag = m[0];
        const url = clean(tag.match(/\burl=["']([^"']+)["']/i)?.[1]);
        const type = tag.match(/\btype=["']([^"']+)["']/i)?.[1] || '';
        if (isUsable(url, type)) return url;
    }
    // 4) <image><url>…</url></image> or itunes:image
    const imageTag = xmlTag(item, ['image']);
    if (imageTag) {
        const url = clean(xmlTag(imageTag, ['url']) || imageTag.match(/\bhref=["']([^"']+)["']/i)?.[1]);
        if (isUsable(url)) return url;
    }
    const itunes = item.match(/<itunes:image\b[^>]*\bhref=["']([^"']+)["'][^>]*>/i);
    if (itunes) { const url = clean(itunes[1]); if (isUsable(url)) return url; }
    // 5) First <img src> inside the description / content:encoded
    const body = xmlTag(item, ['content:encoded', 'description', 'summary', 'content']);
    const img = body.match(/<img\b[^>]*\bsrc=["']([^"']+)["']/i);
    if (img) { const url = clean(img[1]); if (isUsable(url)) return url; }
    return '';
}

const BULLISH_RE = /\b(surge|surges|soar|soars|rally|rallies|jump|jumps|gain|gains|rise|rises|rising|climb|climbs|record high|all-time high|bullish|rebound|rebounds|breakout|approve|approves|approval|adoption|inflow|inflows|accumulat\w*|buy|buys|upbeat|boost)\b/i;
const BEARISH_RE = /\b(crash|crashes|plunge|plunges|drop|drops|fall|falls|slump|slumps|bearish|hack|hacked|exploit|exploited|scam|fraud|lawsuit|ban|bans|sell-?off|liquidat\w*|outflow|outflows|fear|loss|losses|decline|declines|tank|tanks|dump|dumps|warning|risk|risks|collapse|collapses|bankrupt\w*|tumble|tumbles|slide|slides|dip|dips)\b/i;
const IMPORTANT_RE = /\b(sec|etf|cftc|fed|federal reserve|rate hike|rate cut|cpi|inflation|halving|regulation|regulator|regulators|hack|hacked|exploit|bankrupt\w*|collapse|all-time high|ath|lawsuit|settlement|treasury)\b/i;

function deriveSentimentFromText(text) {
    const counts = { bullish: 0, bearish: 0, important: 0 };
    const title = String(text || '');
    const bull = title.match(new RegExp(BULLISH_RE.source, 'gi')) || [];
    const bear = title.match(new RegExp(BEARISH_RE.source, 'gi')) || [];
    const important = title.match(new RegExp(IMPORTANT_RE.source, 'gi')) || [];
    counts.bullish = Math.min(20, bull.length);
    counts.bearish = Math.min(20, bear.length);
    counts.important = Math.min(20, important.length);
    return counts;
}

function deriveSentiment(votes) {
    const v = votes || {};
    const bullish = Number(v.bullish) || 0;
    const bearish = Number(v.bearish) || 0;
    if (bullish > bearish) return 'bullish';
    if (bearish > bullish) return 'bearish';
    return 'neutral';
}

const COIN_NAMES = [
    ['bitcoin', 'BTC'], ['btc', 'BTC'], ['ethereum', 'ETH'], ['ether', 'ETH'], ['eth', 'ETH'],
    ['solana', 'SOL'], ['sol', 'SOL'], ['ripple', 'XRP'], ['xrp', 'XRP'], ['binance coin', 'BNB'], ['bnb', 'BNB'],
    ['dogecoin', 'DOGE'], ['doge', 'DOGE'], ['cardano', 'ADA'], ['ada', 'ADA'], ['avalanche', 'AVAX'], ['avax', 'AVAX'],
    ['polkadot', 'DOT'], ['dot', 'DOT'], ['chainlink', 'LINK'], ['link', 'LINK'], ['litecoin', 'LTC'], ['ltc', 'LTC'],
    ['tron', 'TRX'], ['trx', 'TRX'], ['toncoin', 'TON'], ['shiba inu', 'SHIB'], ['shib', 'SHIB'], ['pepe', 'PEPE'],
    ['sui', 'SUI'], ['aptos', 'APT'], ['arbitrum', 'ARB'], ['optimism', 'OP'], ['cosmos', 'ATOM'], ['atom', 'ATOM'],
    ['filecoin', 'FIL'], ['hedera', 'HBAR'], ['stellar', 'XLM'], ['uniswap', 'UNI'], ['aave', 'AAVE'],
    ['polygon', 'POL'], ['matic', 'POL'], ['near protocol', 'NEAR'], ['worldcoin', 'WLD'], ['bittensor', 'TAO'],
    ['hyperliquid', 'HYPE'], ['injective', 'INJ'], ['starknet', 'STRK'], ['bonk', 'BONK'], ['floki', 'FLOKI'],
];

function extractCoins(...texts) {
    const haystack = texts.filter(Boolean).join(' ');
    const found = new Set();
    for (const [name, symbol] of COIN_NAMES) {
        const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        if (new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, 'i').test(haystack)) found.add(symbol);
    }
    const upper = haystack.match(/\b[A-Z]{2,10}\b/g) || [];
    const KNOWN = new Set(['BTC', 'ETH', 'SOL', 'XRP', 'BNB', 'DOGE', 'ADA', 'AVAX', 'DOT', 'LINK', 'LTC', 'TRX', 'SHIB', 'PEPE', 'SUI', 'APT', 'ARB', 'OP', 'ATOM', 'FIL', 'TON', 'NEAR', 'UNI', 'AAVE', 'POL', 'WLD', 'TAO', 'HYPE', 'INJ', 'STRK', 'BONK', 'FLOKI', 'HBAR', 'XLM']);
    for (const token of upper) if (KNOWN.has(token)) found.add(token);
    return [...found].slice(0, 12);
}

function parseRssItems(xml, feed, nowDate) {
    const out = [];
    const source = String(xml || '');
    let items = source.match(/<item\b[\s\S]*?<\/item>/gi) || [];
    const isAtom = !items.length;
    if (isAtom) items = source.match(/<entry\b[\s\S]*?<\/entry>/gi) || [];
    for (const item of items) {
        const headline = stripHtml(xmlTag(item, ['title']));
        if (!headline) continue;
        const link = extractLink(item);
        if (!link || !/^https?:\/\//i.test(link)) continue;
        const description = stripHtml(xmlTag(item, ['description', 'content:encoded', 'summary', 'content'])).slice(0, 600);
        const pubRaw = decodeEntities(xmlTag(item, ['pubDate', 'published', 'updated', 'dc:date'])).trim();
        let published = pubRaw ? new Date(pubRaw) : nowDate;
        if (Number.isNaN(published.getTime())) published = nowDate;
        const categories = [];
        const catRe = /<category[^>]*>([\s\S]*?)<\/category>/gi;
        let cm;
        while ((cm = catRe.exec(item))) {
            const c = stripHtml(cm[1]);
            if (c) categories.push(c);
        }
        const catTermRe = /<category\b[^>]*term=["']([^"']+)["'][^>]*\/?>/gi;
        let ct;
        while ((ct = catTermRe.exec(item))) {
            const c = stripHtml(ct[1]);
            if (c) categories.push(c);
        }
        const textForCoins = `${headline} ${categories.join(' ')} ${description}`;
        const coins = extractCoins(headline, categories.join(' '), textForCoins.slice(0, 400));
        const votes = deriveSentimentFromText(headline);
        const guid = decodeEntities(xmlTag(item, ['guid'])).trim();
        const externalId = `rss:${feed.slug}:${(guid || link).slice(0, 220)}`;
        out.push({
            external_id: externalId.slice(0, 240),
            headline: headline.slice(0, 600),
            source_title: feed.title,
            source_domain: feed.domain,
            source_url: link.slice(0, 800),
            coins,
            sentiment_votes: votes,
            published_at: published,
            category_filter: feed.slug,
            image_url: extractImage(item),
            fetched_at: nowDate,
        });
    }
    return out;
}

async function fetchFeed(feed) {
    const res = await fetch(feed.url, {
        headers: {
            Accept: 'application/rss+xml, application/xml, text/xml, */*;q=0.8',
            'User-Agent': 'Mozilla/5.0 (compatible; ScanrNews/1.0; +https://scanrhq.vercel.app)',
        },
        signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const xml = await res.text();
    if (!/<rss|<feed|<item/i.test(xml)) throw new Error('Response was not an RSS feed');
    return xml;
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
    await setStatus({ lastRunAt: now });

    const failures = [];
    const ops = [];
    let feedsOk = 0;

    try {
        const results = await Promise.all(FEEDS.map(async (feed) => {
            try {
                const xml = await fetchFeed(feed);
                return { feed, items: parseRssItems(xml, feed, now) };
            } catch (err) {
                failures.push({ feed: feed.slug, error: err.message });
                console.warn(`[NewsSync] feed "${feed.slug}" failed: ${err.message}`);
                return { feed, items: [] };
            }
        }));
        const unique = new Map();
        for (const { feed, items } of results) {
            if (items.length) feedsOk += 1;
            for (const item of items) {
                unique.set(`${item.external_id}`, { ...item });
                ops.push(item);
            }
        }
        const seen = new Set();
        const writes = [];
        for (const item of ops) {
            const key = `${item.external_id}|${item.category_filter}`;
            if (seen.has(key)) continue;
            seen.add(key);
            writes.push({
                updateOne: {
                    filter: { external_id: item.external_id, category_filter: item.category_filter },
                    update: { $set: item },
                    upsert: true,
                },
            });
        }
        // Which of these rows are genuinely new? Only fresh headlines become
        // in-app notifications (capped per sync inside notifications.notifyNewsItems).
        let newItems = [];
        if (ops.length) {
            const extIds = [...new Set(ops.map((it) => it.external_id))];
            const existingRows = await NewsItem.find({ external_id: { $in: extIds } }).select('external_id category_filter').lean();
            const existingKeys = new Set(existingRows.map((r) => `${r.external_id}|${r.category_filter}`));
            newItems = ops.filter((it) => !existingKeys.has(`${it.external_id}|${it.category_filter}`));
        }
        // SYS-17: if every feed failed (or returned nothing usable), abort BEFORE any delete —
        // keep the last-good news instead of pruning/clearing against an empty upstream.
        if (!feedsOk || !writes.length) {
            throw new Error(`News sync aborted: ${feedsOk}/${FEEDS.length} feed(s) returned usable items. Last-good news kept.`);
        }
        await NewsItem.bulkWrite(writes, { ordered: false });
        // Retention/pruning only runs on a healthy sync (>= 5 usable items).
        if (writes.length >= 5) {
            await NewsItem.deleteMany({ published_at: { $lt: new Date(now.getTime() - 30 * 86400000) } });
            const count = await NewsItem.estimatedDocumentCount();
            if (count > MAX_ROWS) {
                const old = await NewsItem.find({}).sort({ published_at: 1 }).limit(count - MAX_ROWS).select('_id').lean();
                if (old.length) await NewsItem.deleteMany({ _id: { $in: old.map((d) => d._id) } });
            }
        }
        // In-app news notifications for the newest fresh headlines (best effort).
        if (newItems.length) {
            try { await notifications.notifyNewsItems(newItems); } catch (_) { /* never fail the sync */ }
        }
        // Remove legacy CryptoPanic rows that are no longer refreshed (only after a healthy sync).
        await NewsItem.deleteMany({ external_id: /^cp:/ }).catch(() => {});

        const durationMs = Date.now() - started;
        const total = unique.size;
        const ok = feedsOk > 0;
        const errorText = failures.length
            ? `${failures.length}/${FEEDS.length} feed(s) failed: ${failures.slice(0, 3).map((f) => `${f.feed} (${f.error})`).join('; ')}`
            : '';
        if (ok) console.log(`[NewsSync] synced ${total} item(s) from ${feedsOk}/${FEEDS.length} RSS feeds in ${durationMs}ms`);
        else console.error(`[NewsSync] run failed: ${errorText || 'all feeds failed'}`);

        const patch = {
            lastRunAt: now,
            lastError: errorText,
            lastCount: total,
            lastDurationMs: durationMs,
            lastDetails: { configured: true, source: 'rss', feeds: FEEDS.map((f) => f.slug), feedsOk, failures: failures.slice(0, 10) },
        };
        if (ok) patch.lastSuccessAt = new Date();
        await setStatus(patch);
        return { ok, total, failures, durationMs, error: errorText || undefined };
    } catch (err) {
        console.error(`[NewsSync] job failed: ${err.message}`);
        await setStatus({ lastRunAt: now, lastError: err.message, lastDurationMs: Date.now() - started, lastDetails: { configured: true, source: 'rss', failures } });
        return { ok: false, total: 0, failures, error: err.message };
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
            // Migrate away from old CryptoPanic rows: only RSS-sourced rows count as fresh.
            const rssCount = await NewsItem.countDocuments({ external_id: /^rss:/ }).catch(() => 0);
            if (stale || count === 0 || rssCount === 0) await runNewsSync();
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

function stopNewsScheduler() {
    if (intervalTimer) clearInterval(intervalTimer);
    intervalTimer = null;
}

module.exports = {
    getApiKey,
    isConfigured: () => true,
    runNewsSync,
    startNewsScheduler,
    stopNewsScheduler,
    deriveSentiment,
    FEEDS,
    __test: { parseRssItems, decodeEntities, stripHtml, deriveSentimentFromText, extractCoins, extractImage, getApiKey },
};
