'use strict';

/**
 * Automatic macro-economic calendar pipeline (server-side only).
 *
 * Pulls scheduled releases (central-bank decisions, CPI, jobs, GDP, PMIs…)
 * for the major economies from TradingView's public Economic Calendar feed and
 * upserts them into the EconomicEvent collection as type "macro".
 *
 * No API key is required. Every run refreshes a rolling window (recent history
 * + the next three weeks) so the calendar fills dates on its own; actual and
 * forecast values are updated as releases happen. The static FOMC/CPI/Jobs seed
 * schedule is retired once the live feed succeeds.
 */

const crypto = require('crypto');
const { EconomicEvent, CalendarJobStatus } = require('./models');
const config = require('./utils/calendarConfig');

let running = false;
let intervalTimer = null;
let onSynced = null;

// Routine auction results, mortgage-rate tables and export-sales line items
// are technically "medium" in the upstream feed but add noise to a trading
// calendar; keep them out of the default view.
const NOISE_TITLE_RE = /\b(auction|allotted at high|bid-to-cover|total accepted|mba\b|mortgage|usda|pork|export sales|baker hughes|rig count|contract rate|effective rate|points|overall comprehensive risk|money supply|4-week|8-week|13-week|26-week|52-week|52 week|bill|note|bond)\b/i;

const COUNTRY_META = {
    US: { name: 'US', currency: 'USD' },
    EU: { name: 'Eurozone', currency: 'EUR' },
    DE: { name: 'Germany', currency: 'EUR' },
    GB: { name: 'UK', currency: 'GBP' },
    JP: { name: 'Japan', currency: 'JPY' },
    CA: { name: 'Canada', currency: 'CAD' },
    AU: { name: 'Australia', currency: 'AUD' },
    NZ: { name: 'New Zealand', currency: 'NZD' },
    CN: { name: 'China', currency: 'CNY' },
    CH: { name: 'Switzerland', currency: 'CHF' },
    FR: { name: 'France', currency: 'EUR' },
    IT: { name: 'Italy', currency: 'EUR' },
    ES: { name: 'Spain', currency: 'EUR' },
    IN: { name: 'India', currency: 'INR' },
    BR: { name: 'Brazil', currency: 'BRL' },
    KR: { name: 'South Korea', currency: 'KRW' },
    SG: { name: 'Singapore', currency: 'SGD' },
    MX: { name: 'Mexico', currency: 'MXN' },
    ZA: { name: 'South Africa', currency: 'ZAR' },
    TR: { name: 'Turkey', currency: 'TRY' },
};

function cleanText(value, max = 800) {
    return String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, max);
}

function fmtMetric(value, unit) {
    if (value === null || value === undefined || value === '') return '—';
    const text = typeof value === 'number' && Number.isFinite(value)
        ? String(Math.round(value * 10000) / 10000)
        : cleanText(value, 40);
    if (!text) return '—';
    if (!unit || unit === 'index') return text;
    if (unit === '%') return `${text}%`;
    return `${text} ${unit}`;
}

function mapImpact(importance) {
    const n = Number(importance);
    if (n >= 1) return 'high';
    if (n === 0) return 'medium';
    return 'low';
}

function normalizeEvent(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const country = String(raw.country || '').trim().toUpperCase();
    const title = cleanText(raw.title || raw.indicator || '', 150);
    const startsAt = new Date(raw.date);
    if (!title || Number.isNaN(startsAt.getTime())) return null;
    const meta = COUNTRY_META[country] || { name: country || 'Global', currency: raw.currency || '' };
    const currency = cleanText(raw.currency || meta.currency || '', 12);
    const countryLabel = meta.name && meta.name !== 'Global' ? meta.name : (currency || 'Global');
    const fullTitle = `${countryLabel} ${title}`.slice(0, 180);
    const unit = raw.unit === undefined || raw.unit === null ? '' : String(raw.unit).trim().slice(0, 12);
    const forecast = fmtMetric(raw.forecast, unit);
    const previous = fmtMetric(raw.previous, unit);
    const actual = fmtMetric(raw.actual, unit);
    const indicator = cleanText(raw.indicator || '', 160);
    const sourceUrl = /^https?:\/\//i.test(String(raw.source_url || ''))
        ? String(raw.source_url).slice(0, 500)
        : 'https://www.tradingview.com/economic-calendar/';
    const stableId = raw.id
        ? String(raw.id)
        : crypto.createHash('sha1').update(`${country}|${title}|${startsAt.toISOString()}|${indicator}`).digest('hex').slice(0, 20);
    return {
        seedKey: `macro:tv:${stableId}`.slice(0, 190),
        title: fullTitle,
        type: 'macro',
        impact: mapImpact(raw.importance),
        startsAt,
        endsAt: null,
        allDay: false,
        coins: [],
        description: cleanText(raw.comment || '', 300),
        volatilityNote: '',
        details: {
            provider: 'TradingView Economic Calendar',
            country: countryLabel,
            currency,
            forecast,
            previous,
            actual,
        },
        source: 'tradingview',
        sourceUrl,
        isActive: true,
    };
}

async function setStatus(patch) {
    try {
        await CalendarJobStatus.findOneAndUpdate(
            { key: 'macro' },
            { $set: patch },
            { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
        );
    } catch (err) {
        console.error('[MacroSync] could not persist job status:', err.message);
    }
}

async function fetchCalendarWindow(fromIso, toIso, countries) {
    const url = `${config.MACRO_API_BASE}?from=${encodeURIComponent(fromIso)}&to=${encodeURIComponent(toIso)}&countries=${encodeURIComponent(countries.join(','))}`;
    const res = await fetch(url, {
        headers: {
            Accept: 'application/json',
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36',
            Origin: 'https://www.tradingview.com',
            Referer: 'https://www.tradingview.com/',
        },
        signal: AbortSignal.timeout(25000),
    });
    if (!res.ok) throw new Error(`Calendar feed returned HTTP ${res.status}`);
    const payload = await res.json();
    if (!payload || !Array.isArray(payload.result)) throw new Error('Unexpected economic calendar response format');
    return payload.result;
}

async function runMacroSync() {
    if (running) return { ok: false, skipped: true, error: 'Macro event sync already running.' };
    running = true;
    const started = Date.now();
    const now = new Date();
    await setStatus({ lastRunAt: now });

    const from = new Date(now.getTime() - config.MACRO_PAST_DAYS * 86400000);
    const to = new Date(now.getTime() + config.MACRO_FUTURE_DAYS * 86400000);
    const countries = config.getMacroCountries();

    try {
        const rawEvents = await fetchCalendarWindow(from.toISOString(), to.toISOString(), countries);
        const byKey = new Map();
        let skipped = 0;
        for (const raw of rawEvents) {
            // Default to medium + high impact releases so the calendar stays
            // focused on market-moving events rather than routine surveys.
            if (!config.MACRO_INCLUDE_LOW) {
                if (Number(raw?.importance) < 0) continue;
                if (NOISE_TITLE_RE.test(`${raw?.title || ''} ${raw?.indicator || ''}`)) continue;
            }
            const doc = normalizeEvent(raw);
            if (!doc) { skipped += 1; continue; }
            byKey.set(doc.seedKey, doc);
        }
        const docs = [...byKey.values()];
        if (!docs.length) throw new Error('Economic calendar feed returned no usable events.');
        // SYS-17 sanity guard: a partial/empty upstream response must never wipe the last-good
        // calendar. Refuse the run (and its deleteMany below) when the feed drops sharply.
        const existingCount = await EconomicEvent.countDocuments({ source: 'tradingview' });
        if (existingCount >= 50 && docs.length < Math.floor(existingCount * 0.5)) {
            throw new Error(`Calendar sync aborted: feed returned ${docs.length} events vs ${existingCount} stored (possible partial upstream response). Last-good calendar kept.`);
        }

        const ops = docs.map((doc) => ({
            updateOne: {
                filter: { seedKey: doc.seedKey },
                update: { $set: doc },
                upsert: true,
            },
        }));
        const chunks = [];
        for (let i = 0; i < ops.length; i += 400) chunks.push(ops.slice(i, i + 400));
        await Promise.all(chunks.map((chunk) => EconomicEvent.bulkWrite(chunk, { ordered: false })));

        // Keep only the latest rolling window of auto-synced macro rows.
        const ids = docs.map((doc) => doc.seedKey);
        await EconomicEvent.deleteMany({ source: 'tradingview', seedKey: { $nin: ids } });

        // The live feed supplies FOMC/CPI/Jobs, so drop the old hard-coded seeds.
        await EconomicEvent.deleteMany({ source: 'macro_seed' });

        const durationMs = Date.now() - started;
        const patch = {
            lastSuccessAt: new Date(),
            lastError: skipped ? `${skipped} feed item(s) skipped (missing title/date).` : '',
            lastCount: docs.length,
            lastDurationMs: durationMs,
            lastDetails: {
                source: 'tradingview',
                countries,
                from: from.toISOString(),
                to: to.toISOString(),
                skipped,
            },
        };
        await setStatus(patch);
        console.log(`[MacroSync] synced ${docs.length} event(s) from TradingView for ${countries.length} economies in ${durationMs}ms`);
        try { if (typeof onSynced === 'function') onSynced(); } catch (_) { /* cache refresh is best-effort */ }
        return { ok: true, total: docs.length, skipped, durationMs, from: from.toISOString(), to: to.toISOString(), countries };
    } catch (err) {
        console.error('[MacroSync] job failed:', err.message);
        await setStatus({ lastError: err.message, lastDurationMs: Date.now() - started });
        return { ok: false, total: 0, error: err.message, durationMs: Date.now() - started };
    } finally {
        running = false;
    }
}

function startMacroScheduler() {
    if (intervalTimer) return;
    const interval = config.MACRO_SYNC_INTERVAL_MS;
    const kickoff = async () => {
        try {
            const status = await CalendarJobStatus.findOne({ key: 'macro' }).lean();
            const lastOk = status?.lastSuccessAt ? new Date(status.lastSuccessAt).getTime() : 0;
            const stale = !lastOk || (Date.now() - lastOk) >= interval;
            const count = await EconomicEvent.countDocuments({ source: 'tradingview' });
            if (stale || count === 0) await runMacroSync();
        } catch (err) {
            console.error('[MacroSync] startup run failed:', err.message);
        }
    };
    const kick = setTimeout(kickoff, 4500);
    if (kick.unref) kick.unref();
    intervalTimer = setInterval(() => {
        runMacroSync().catch((err) => console.error('[MacroSync] scheduled run failed:', err.message));
    }, interval);
    if (intervalTimer.unref) intervalTimer.unref();
}

function stopMacroScheduler() {
    if (intervalTimer) clearInterval(intervalTimer);
    intervalTimer = null;
}

function setOnSynced(fn) {
    onSynced = typeof fn === 'function' ? fn : null;
}

module.exports = {
    runMacroSync,
    startMacroScheduler,
    stopMacroScheduler,
    setOnSynced,
    COUNTRY_META,
    __test: { normalizeEvent, mapImpact, fmtMetric },
};
