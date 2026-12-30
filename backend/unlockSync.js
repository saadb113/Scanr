'use strict';

/**
 * DefiLlama Token Unlocks pipeline (server-side only).
 *
 * DefiLlama's documented free bulk endpoint (/emissions) is now Pro-only, so
 * this job uses DefiLlama's public unlocks dataset:
 *   https://defillama-datasets.llama.fi/emissionsProtocolsList
 *   https://defillama-datasets.llama.fi/emissions/{protocolSlug}
 * (the same files defillama.com/unlocks renders) for our tracked token list,
 * with per-protocol error isolation so one failing protocol never kills a run.
 *
 * Normalized rows are upserted into the TokenUnlock collection. Internal API
 * endpoints read only from MongoDB — the frontend never calls DefiLlama.
 */

const { TokenUnlock, CalendarJobStatus } = require('./models');
const config = require('./utils/calendarConfig');

const FETCH_TIMEOUT_MS = 25000;
let running = false;
let intervalTimer = null;

function round(n, d = 2) {
    const num = Number(n);
    if (!Number.isFinite(num)) return null;
    const f = 10 ** d;
    return Math.round(num * f) / f;
}

async function fetchJson(url, timeoutMs = FETCH_TIMEOUT_MS) {
    const res = await fetch(url, {
        headers: { Accept: 'application/json', 'User-Agent': 'Scanr/1.0 (+economic-calendar)' },
        signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
}

async function loadPrice(tokenRef) {
    if (!tokenRef) return null;
    try {
        const data = await fetchJson(`${config.DEFILLAMA_PRICE_BASE}/prices/current/${tokenRef}`, 12000);
        const coins = data?.coins || {};
        return coins[tokenRef] || Object.values(coins)[0] || null;
    } catch (_) {
        return null;
    }
}

function fallbackSymbol(slug, payload) {
    const gecko = String(payload?.gecko_id || '').trim();
    if (gecko) return gecko.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 12);
    const name = String(payload?.name || slug || 'TOKEN').replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
    return name.slice(0, 10) || 'TOKEN';
}

/**
 * Normalize one DefiLlama emissions dataset file into TokenUnlock rows.
 * metadata.events gives dated vesting events (cliff + linear rate changes);
 * events on the same UTC day are grouped into one unlock row with an
 * allocation_breakdown array.
 */
function parseProtocolUnlocks(slug, payload, priceInfo, nowDate) {
    const name = String(payload?.name || slug);
    const symbol = String(priceInfo?.symbol || fallbackSymbol(slug, payload)).toUpperCase();
    const tokenRef = payload?.metadata?.token
        || (payload?.gecko_id ? `coingecko:${payload.gecko_id}` : '');
    const supplyTotal = Number(payload?.supplyMetrics?.maxSupply)
        || Number(payload?.metadata?.total)
        || Number(payload?.supplyMetrics?.adjustedSupply)
        || null;
    const price = Number(priceInfo?.price);
    const priceUsd = Number.isFinite(price) && price > 0 ? price : null;
    const events = Array.isArray(payload?.metadata?.events) ? payload.metadata.events : [];
    const nowSec = Math.floor(nowDate.getTime() / 1000);
    const fromSec = nowSec - config.UNLOCK_PAST_DAYS * 86400;
    const toSec = nowSec + config.UNLOCK_FUTURE_DAYS * 86400;
    const groups = new Map();

    for (const ev of events) {
        const ts = Number(ev?.timestamp);
        if (!Number.isFinite(ts) || ts < fromSec || ts > toSec) continue;
        const tokens = Array.isArray(ev.noOfTokens)
            ? ev.noOfTokens.map((x) => Number(x)).filter((x) => Number.isFinite(x) && x > 0)
            : [];
        const amount = tokens.length ? Math.max(...tokens) : 0;
        if (!(amount > 0)) continue;
        const dateKey = new Date(ts * 1000).toISOString().slice(0, 10);
        let group = groups.get(dateKey);
        if (!group) {
            group = { timestamp: ts, total: 0, types: new Set(), allocations: [] };
            groups.set(dateKey, group);
        }
        group.timestamp = Math.min(group.timestamp, ts);
        group.total += amount;
        const unlockType = ev.unlockType === 'linear' ? 'linear' : 'cliff';
        group.types.add(unlockType);
        group.allocations.push({
            category: ev.category || 'unlock',
            unlock_type: unlockType,
            amount_tokens: round(amount, 4),
            description: String(ev.description || '').slice(0, 300),
        });
    }

    const rows = [];
    for (const [dateKey, group] of groups.entries()) {
        const unlockType = group.types.has('cliff') ? 'cliff' : 'linear';
        const unlockDate = new Date(group.timestamp * 1000);
        const pct = supplyTotal && supplyTotal > 0
            ? round((group.total / supplyTotal) * 100, 4)
            : null;
        const usd = priceUsd != null ? round(group.total * priceUsd, 2) : null;
        rows.push({
            external_id: `defillama:${slug}:${dateKey}:${unlockType}`,
            protocol_slug: slug,
            symbol,
            name,
            unlock_date: unlockDate,
            amount_tokens: round(group.total, 4),
            usd_value: usd,
            pct_of_supply: pct,
            unlock_type: unlockType,
            allocation_breakdown: group.allocations,
            price_usd: priceUsd,
            token_ref: tokenRef,
            source: 'defillama',
            source_url: `https://defillama.com/unlocks/${slug}`,
            fetched_at: nowDate,
        });
    }
    return rows;
}

async function setStatus(patch) {
    try {
        await CalendarJobStatus.findOneAndUpdate(
            { key: 'unlocks' },
            { $set: patch },
            { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
        );
    } catch (e) {
        console.error('[UnlockSync] could not persist job status:', e.message);
    }
}

async function runUnlockSync({ slugs } = {}) {
    if (running) return { ok: false, skipped: true, error: 'Unlock sync already running.' };
    running = true;
    const started = Date.now();
    const now = new Date();
    await setStatus({ lastRunAt: now });

    const tracked = Array.isArray(slugs) && slugs.length ? slugs : config.getTrackedUnlockSlugs();
    const failures = [];
    const skippedSlugs = [];
    const perProtocol = [];
    let total = 0;

    try {
        // Note: the public emissionsProtocolsList file does not include every
        // slug that still has a valid /emissions/{slug} dataset, so we try
        // every tracked slug directly and isolate failures per protocol.
        const targets = tracked.slice();

        const queue = targets.slice();
        const worker = async () => {
            while (queue.length) {
                const slug = queue.shift();
                try {
                    const payload = await fetchJson(
                        `${config.DEFILLAMA_DATASETS_BASE}/emissions/${encodeURIComponent(slug)}`,
                        FETCH_TIMEOUT_MS,
                    );
                    const tokenRef = payload?.metadata?.token
                        || (payload?.gecko_id ? `coingecko:${payload.gecko_id}` : '');
                    const priceInfo = await loadPrice(tokenRef);
                    const docs = parseProtocolUnlocks(slug, payload, priceInfo, now);
                    if (docs.length) {
                        const ops = docs.map((doc) => ({
                            updateOne: {
                                filter: { external_id: doc.external_id },
                                update: { $set: doc },
                                upsert: true,
                            },
                        }));
                        await TokenUnlock.bulkWrite(ops, { ordered: false });
                        const ids = docs.map((d) => d.external_id);
                        const windowStart = new Date(now.getTime() - config.UNLOCK_PAST_DAYS * 86400000);
                        const windowEnd = new Date(now.getTime() + config.UNLOCK_FUTURE_DAYS * 86400000);
                        // SYS-17: only prune stale rows for this protocol when the fresh payload is
                        // plausibly complete; a sharply smaller response keeps the last-good rows.
                        const existing = await TokenUnlock.countDocuments({
                            source: 'defillama', protocol_slug: slug, unlock_date: { $gte: windowStart, $lte: windowEnd }, external_id: { $nin: ids },
                        });
                        if (existing < 10 || docs.length >= Math.floor(existing * 0.5)) {
                            await TokenUnlock.deleteMany({
                                source: 'defillama',
                                protocol_slug: slug,
                                unlock_date: { $gte: windowStart, $lte: windowEnd },
                                external_id: { $nin: ids },
                            });
                        } else {
                            console.warn(`[UnlockSync] ${slug}: payload returned ${docs.length} unlocks vs ${existing} stale rows — skipping prune to keep last-good data.`);
                        }
                    }
                    total += docs.length;
                    perProtocol.push({ slug, count: docs.length });
                } catch (err) {
                    failures.push({ slug, error: err.message });
                    console.warn(`[UnlockSync] ${slug} failed: ${err.message}`);
                }
            }
        };
        const workers = Array.from({ length: Math.max(1, Math.min(4, targets.length)) }, () => worker());
        await Promise.all(workers);

        const durationMs = Date.now() - started;
        let errorText = '';
        if (!targets.length) errorText = 'No tracked unlock protocols matched the DefiLlama dataset list.';
        else if (failures.length) {
            errorText = `${failures.length}/${targets.length} protocol(s) failed: ${failures.slice(0, 3).map((f) => `${f.slug} (${f.error})`).join('; ')}`;
            console.error(`[UnlockSync] run completed with failures: ${errorText}`);
        }
        const ok = targets.length > 0 && failures.length < targets.length;
        const patch = {
            lastRunAt: now,
            lastError: errorText,
            lastCount: total,
            lastDurationMs: durationMs,
            lastDetails: {
                protocolsRequested: tracked.length,
                protocolsSynced: perProtocol.length,
                protocolsFailed: failures.length,
                skippedSlugs,
                failures: failures.slice(0, 15),
            },
        };
        if (ok) patch.lastSuccessAt = new Date();
        await setStatus(patch);
        if (ok && !failures.length) {
            console.log(`[UnlockSync] synced ${total} unlock row(s) from ${perProtocol.length} protocol(s) in ${durationMs}ms`);
        }
        return {
            ok,
            total,
            protocols: perProtocol.length,
            failures,
            skippedSlugs,
            durationMs,
            error: errorText || undefined,
        };
    } catch (err) {
        console.error(`[UnlockSync] job failed: ${err.message}`);
        await setStatus({ lastRunAt: now, lastError: err.message, lastDurationMs: Date.now() - started });
        return { ok: false, total, error: err.message, failures };
    } finally {
        running = false;
    }
}

function startUnlockScheduler() {
    if (intervalTimer) return;
    const interval = config.UNLOCK_SYNC_INTERVAL_MS;
    const kickoff = async () => {
        try {
            const status = await CalendarJobStatus.findOne({ key: 'unlocks' }).lean();
            const lastOk = status?.lastSuccessAt ? new Date(status.lastSuccessAt).getTime() : 0;
            const stale = !lastOk || (Date.now() - lastOk) >= interval;
            const count = await TokenUnlock.estimatedDocumentCount();
            if (stale || count === 0) await runUnlockSync();
        } catch (err) {
            console.error('[UnlockSync] startup run failed:', err.message);
        }
    };
    const kick = setTimeout(kickoff, 2500);
    if (kick.unref) kick.unref();
    intervalTimer = setInterval(() => {
        runUnlockSync().catch((err) => console.error('[UnlockSync] scheduled run failed:', err.message));
    }, interval);
    if (intervalTimer.unref) intervalTimer.unref();
}

module.exports = {
    runUnlockSync,
    startUnlockScheduler,
    parseProtocolUnlocks,
    fetchJson,
};
