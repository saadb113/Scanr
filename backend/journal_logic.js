'use strict';

// Pure journal accounting / validation logic (JRNL-01..23). Kept free of DB and
// network so every allocation rule is unit-testable with mock fixtures only.
// Invariants: a fill / closed-PnL record / funding row is allocated to at most
// one journal entry, allocated quantity never exceeds the source quantity, and
// ambiguous attribution is flagged for review instead of guessed.

const EPS = 1e-9;
const num = (v, f = 0) => { const n = Number(v); return Number.isFinite(n) ? n : f; };
const round = (n, d = 8) => { const f = 10 ** d; return Math.round(num(n) * f) / f; };
const timeMs = (v) => { const t = v instanceof Date ? v.getTime() : (typeof v === 'number' ? v : Date.parse(v)); return Number.isFinite(t) ? t : 0; };
const sideOf = (s) => (/short|sell/i.test(String(s || '')) ? 'SHORT' : 'LONG');

// ── Close reason (JRNL-21) ──────────────────────────────────────────────────
const CLOSE_REASONS = ['SL', 'TP', 'manual', 'liquidation', 'canceled', 'grid', 'unknown', 'other'];
function normalizeCloseReason(raw) {
    const r = String(raw || '').trim();
    if (CLOSE_REASONS.includes(r)) return r;
    const t = r.toUpperCase().replace(/[^A-Z]/g, '');
    if (t === 'SLHIT' || t === 'STOPLOSS' || t === 'SL') return 'SL';
    if (t === 'TPHIT' || t === 'TAKEPROFIT' || t === 'TP') return 'TP';
    if (t.includes('LIQUIDATION') || t === 'ADL') return 'liquidation';
    if (t.includes('CANCEL')) return 'canceled';
    if (t === 'GRID') return 'grid';
    if (t === 'MANUAL' || t === 'MARKET' || t === 'LIMIT') return 'manual';
    return r ? 'unknown' : '';
}
// Venue order type wins. Price proximity is only a labelled inference inside a
// tight ±0.12% band around the level — an exit far beyond TP is NOT a TP hit.
function classifyClose({ rawType, side, exitPrice, stopLoss, takeProfit } = {}) {
    const t = String(rawType || '').toUpperCase().replace(/[^A-Z]/g, '');
    if (t.includes('LIQUIDATION') || t.includes('ADL')) return 'liquidation';
    if (t.includes('TAKEPROFIT')) return 'TP';
    if (t.includes('STOPLOSS') || t.includes('STOPMARKET') || t.includes('STOPLIMIT') || t === 'STOP') return 'SL';
    if (t === 'MARKET' || t === 'LIMIT' || t.includes('MANUAL')) return 'manual';
    const tol = 0.0012;
    const px = num(exitPrice); const sl = num(stopLoss); const tp = num(takeProfit);
    if (px > 0) {
        if (tp > 0 && Math.abs(px - tp) / tp <= tol) return 'TP';
        if (sl > 0 && Math.abs(px - sl) / sl <= tol) return 'SL';
    }
    // No venue type and not near a level: explicitly unknown, never guessed.
    return 'unknown';
}

// ── Fill allocation (JRNL-01/02/03/07/19) ───────────────────────────────────
// entries: [{id, side, quantity, openedAt/filledAt, orderId}] FIFO by entry time.
// fills:   [{id, orderId, side ('BUY'|'SELL'), qty, price, time, realizedPnl,
//            commission, positionSide?, reduceOnly?}]
// consumed: Map/object fillId -> qty already allocated to OTHER (closed) entries.
function allocateClosingFills(entries, fills, { consumed = {}, spot = false } = {}) {
    const consumedMap = consumed instanceof Map ? new Map(consumed) : new Map(Object.entries(consumed).map(([k, v]) => [String(k), num(v)]));
    const sortedEntries = [...(entries || [])].sort((a, b) => timeMs(a.filledAt || a.openedAt) - timeMs(b.filledAt || b.openedAt));
    const sortedFills = [...(fills || [])].sort((a, b) => timeMs(a.time) - timeMs(b.time));
    const results = new Map();
    for (const e of sortedEntries) {
        results.set(String(e.id ?? e._id), {
            entryId: String(e.id ?? e._id), entryQty: num(e.quantity), exitQty: 0, exitQuote: 0,
            realized: 0, fees: 0, lastFillTime: 0, closeOrderId: '', allocations: [], ambiguous: false, flip: false,
        });
    }
    for (const fill of sortedFills) {
        const fillId = String(fill.id ?? fill.tradeId ?? `${fill.orderId}:${fill.time}:${fill.qty}`);
        let available = num(fill.qty) - (consumedMap.get(fillId) || 0);
        if (!(available > EPS)) continue;
        const fillSide = String(fill.side || '').toUpperCase();
        for (const entry of sortedEntries) {
            if (available <= EPS) break;
            const res = results.get(String(entry.id ?? entry._id));
            const remaining = res.entryQty - res.exitQty;
            if (remaining <= EPS) continue;
            const entrySide = sideOf(entry.side);
            const closeSide = entrySide === 'LONG' ? 'SELL' : 'BUY';
            if (fillSide !== closeSide) continue;
            if (fill.orderId && entry.orderId && String(fill.orderId) === String(entry.orderId)) continue;
            // Hedge mode: positionSide must name this entry's side (BOTH = one-way).
            const ps = String(fill.positionSide || '').toUpperCase();
            if (ps && ps !== 'BOTH' && ps !== entrySide) continue;
            // A fill before the entry filled cannot close it.
            const entryTime = timeMs(entry.filledAt || entry.openedAt);
            if (entryTime && timeMs(fill.time) < entryTime) continue;
            const take = Math.min(available, remaining);
            const ratio = num(fill.qty) > 0 ? take / num(fill.qty) : 0;
            res.exitQty += take;
            res.exitQuote += num(fill.price) * take;
            res.realized += num(fill.realizedPnl) * ratio;
            res.fees += Math.abs(num(fill.commission)) * ratio;
            res.lastFillTime = Math.max(res.lastFillTime, timeMs(fill.time));
            res.closeOrderId = String(fill.orderId || '');
            res.allocations.push({ fillId, orderId: String(fill.orderId || ''), qty: round(take), price: num(fill.price), time: timeMs(fill.time), realizedPnl: round(num(fill.realizedPnl) * ratio), fees: round(Math.abs(num(fill.commission)) * ratio) });
            available -= take;
            consumedMap.set(fillId, (consumedMap.get(fillId) || 0) + take);
        }
        // Leftover opposite-side quantity beyond every open entry is a flip/open
        // (or an unrelated trade) — never forced into a journal entry.
        if (available > EPS && fill.reduceOnly === false) {
            for (const res of results.values()) if (res.allocations.some((a) => a.fillId === fillId)) res.flip = true;
        }
    }
    for (const res of results.values()) {
        res.exitPrice = res.exitQty > EPS ? res.exitQuote / res.exitQty : 0;
        res.remainingQty = Math.max(0, res.entryQty - res.exitQty);
        res.complete = res.entryQty > EPS && res.exitQty >= res.entryQty - 1e-9;
        // Spot sells carry no realised PnL from the venue; caller computes it.
        if (spot) res.realized = 0;
    }
    return { results, consumed: consumedMap };
}

// Bybit closed-PnL records: allocate by identity/time/quantity, never records[0].
// Record `side` is the position side (Buy=long). entryQty comes from the entry.
function allocateBybitClosed(entries, records, { consumed = {} } = {}) {
    const fills = (records || []).map((r) => ({
        id: `bybit:${r.orderId || ''}:${r.createdTime || r.updatedTime}:${r.qty || r.closedSize}`,
        orderId: r.orderId,
        // Convert position side to the closing-fill side allocateClosingFills expects.
        side: String(r.side || '').toLowerCase() === 'sell' ? 'BUY' : 'SELL',
        qty: num(r.qty || r.closedSize),
        price: num(r.avgExitPrice),
        time: num(r.updatedTime || r.createdTime),
        realizedPnl: num(r.closedPnl),
        commission: Math.abs(num(r.openFee)) + Math.abs(num(r.exitFee)),
        avgEntryPrice: num(r.avgEntryPrice),
    })).filter((f) => f.qty > EPS);
    return allocateClosingFills(entries, fills, { consumed });
}

// Aggregate live position quantity across same symbol/side entries (JRNL-01):
// FIFO, capped by each entry's own quantity; total never exceeds the position.
function allocatePosition(entries, positionQty) {
    let available = Math.max(0, num(positionQty));
    const out = new Map();
    const sorted = [...(entries || [])].sort((a, b) => timeMs(a.filledAt || a.openedAt) - timeMs(b.filledAt || b.openedAt));
    for (const e of sorted) {
        const take = Math.min(available, Math.max(0, num(e.quantity)));
        out.set(String(e.id ?? e._id), take);
        available -= take;
    }
    return out;
}

// ── Pagination / completeness (JRNL-04) ─────────────────────────────────────
// fetchPage(cursor) -> array; nextCursor(page, cursor) -> cursor|null.
async function paginate(fetchPage, { pageSize = 1000, maxPages = 50, nextCursor } = {}) {
    const rows = [];
    let cursor = null;
    for (let page = 0; page < maxPages; page += 1) {
        const batch = await fetchPage(cursor);
        if (!Array.isArray(batch) || !batch.length) break;
        rows.push(...batch);
        if (batch.length < pageSize) break;
        const next = nextCursor ? nextCursor(batch, cursor) : null;
        if (next == null || next === cursor) break;
        cursor = next;
        if (page === maxPages - 1) rows.truncated = true;
    }
    return rows;
}
function canFinaliseClose(exitQty, entryQty) {
    return num(entryQty) > EPS && num(exitQty) >= num(entryQty) - 1e-9;
}

// ── Income fallback guard (JRNL-05) ─────────────────────────────────────────
// Symbol-wide income is only usable when exactly one candidate entry exists and
// none of the rows are claimed; otherwise flag for review, import nothing.
function selectUnclaimedIncome(rows, { claimedIds = new Set(), candidateCount = 1 } = {}) {
    if (candidateCount !== 1) return { usable: false, reason: 'ambiguous', rows: [] };
    const unclaimed = (rows || []).filter((r) => !claimedIds.has(String(r.tranId ?? r.id ?? '')));
    if (unclaimed.length !== (rows || []).length) return { usable: false, reason: 'claimed', rows: [] };
    return { usable: unclaimed.length > 0, reason: unclaimed.length ? '' : 'empty', rows: unclaimed };
}

// ── Funding (JRNL-06) ───────────────────────────────────────────────────────
// rows: [{time, income}] signed (received +, paid −). Allocate pro-rata by
// quantity among entries open at that timestamp; each row allocated once.
function allocateFunding(entries, rows) {
    const totals = new Map((entries || []).map((e) => [String(e.id ?? e._id), 0]));
    for (const row of rows || []) {
        const t = timeMs(row.time);
        const open = (entries || []).filter((e) => {
            const start = timeMs(e.filledAt || e.openedAt);
            const end = e.closedAt ? timeMs(e.closedAt) : Infinity;
            return t >= start && t <= end;
        });
        if (!open.length) continue;
        const totalQty = open.reduce((s, e) => s + Math.max(0, num(e.quantity)), 0);
        for (const e of open) {
            const share = totalQty > EPS ? Math.max(0, num(e.quantity)) / totalQty : 1 / open.length;
            totals.set(String(e.id ?? e._id), totals.get(String(e.id ?? e._id)) + num(row.income ?? row.funding) * share);
        }
    }
    return totals;
}

// ── Partial closes (JRNL-07/19/20) ──────────────────────────────────────────
function partialCloseEvents(allocations, { entryPrice = 0, side = 'LONG', spot = false } = {}) {
    return (allocations || []).map((a) => {
        const gross = spot ? (num(a.price) - num(entryPrice)) * num(a.qty) * (sideOf(side) === 'LONG' ? 1 : -1) : num(a.realizedPnl);
        return {
            qty: round(num(a.qty)), exitPrice: round(num(a.price)), pnl: round(gross - num(a.fees)),
            fees: round(num(a.fees)), closedAt: new Date(timeMs(a.time) || Date.now()),
            orderId: String(a.orderId || ''), fillId: String(a.fillId || ''),
        };
    });
}
function dailyPnlFromPartials(entries) {
    const byDay = {};
    for (const e of entries || []) {
        const events = (e.partialCloses && e.partialCloses.length)
            ? e.partialCloses
            : (e.status === 'closed' && e.closedAt ? [{ pnl: num(e.pnl), closedAt: e.closedAt }] : []);
        for (const ev of events) {
            const day = new Date(ev.closedAt).toISOString().slice(0, 10);
            byDay[day] = round((byDay[day] || 0) + num(ev.pnl), 2);
        }
    }
    return byDay;
}

// ── Forex PnL / risk (JRNL-13/16) ───────────────────────────────────────────
// quantity = units. PnL(quote) = (exit−entry)×units×dir, converted quote→account.
// Rate derivation: quote==account → 1; base==account → 1/exit; else caller rate.
function contractSizeFor(symbol) {
    const s = String(symbol || '').toUpperCase();
    if (s.startsWith('XAU')) return 100;
    if (s.startsWith('XAG')) return 5000;
    if (/^[A-Z]{3}_[A-Z]{3}$/.test(s)) return 100000;
    return 1;
}
function quoteToAccountRate({ symbol, accountCurrency = 'USD', exitPrice, rate } = {}) {
    if (num(rate) > 0) return num(rate);
    const [base, quote] = String(symbol || '').toUpperCase().split('_');
    const acct = String(accountCurrency || 'USD').toUpperCase();
    if (!base || !quote) return 1;
    if (quote === acct) return 1;
    if (base === acct && num(exitPrice) > 0) return 1 / num(exitPrice);
    return null; // third-currency conversion required — never guess 1
}
function forexPnl({ symbol, side, entryPrice, exitPrice, quantity, lots, fees = 0, accountCurrency = 'USD', rate } = {}) {
    const units = num(quantity) > 0 ? num(quantity) : num(lots) * contractSizeFor(symbol);
    const r = quoteToAccountRate({ symbol, accountCurrency, exitPrice, rate });
    if (r == null) return { pnl: null, error: `Quote-to-account rate required for ${symbol} on a ${accountCurrency} account.` };
    const dir = sideOf(side) === 'LONG' ? 1 : -1;
    const gross = (num(exitPrice) - num(entryPrice)) * units * dir * r;
    return { pnl: round(gross - Math.abs(num(fees)), 2), gross: round(gross, 2), rate: r, units };
}
function initialRisk({ assetClass, symbol, entryPrice, initialStopLoss, stopLoss, quantity, lots, accountCurrency = 'USD', rate } = {}) {
    const sl = num(initialStopLoss) || num(stopLoss);
    if (!(sl > 0) || !(num(entryPrice) > 0)) return 0;
    const units = num(quantity) > 0 ? num(quantity) : num(lots) * contractSizeFor(symbol);
    if (!(units > 0)) return 0;
    let r = 1;
    if (assetClass === 'forex') {
        r = quoteToAccountRate({ symbol, accountCurrency, exitPrice: sl, rate });
        if (r == null) return 0;
    }
    return Math.abs(num(entryPrice) - sl) * units * r;
}
function rMultipleFor(trade) {
    if (!trade || trade.status !== 'closed') return null;
    const risk = num(trade.initialRisk) > 0 ? num(trade.initialRisk) : initialRisk(trade);
    if (!(risk > EPS)) return null;
    return Math.round((num(trade.pnl) / risk) * 100) / 100;
}

// ── Validation (JRNL-14/15) ─────────────────────────────────────────────────
const USER_EDITABLE_AUTO = ['notes', 'mistakes', 'tags', 'setup', 'emotion', 'rating', 'screenshots'];
const SYNC_OWNED = ['source', 'orderId', 'exchange', 'venue', 'market', 'assetClass', 'symbol', 'side',
    'status', 'entryPrice', 'exitPrice', 'quantity', 'leverage', 'stopLoss', 'takeProfit',
    'openedAt', 'closedAt', 'pnl', 'fees', 'funding', 'tradeId', 'botTradeId', 'closeReason'];
function validateJournalTrade(t = {}) {
    const errors = {};
    if (!(num(t.entryPrice) > 0)) errors.entryPrice = 'Entry price must be greater than 0.';
    if (!(num(t.quantity) > 0)) errors.quantity = 'Quantity must be greater than 0.';
    if (num(t.fees) < 0) errors.fees = 'Fees are stored as a positive amount.';
    const opened = timeMs(t.openedAt);
    if (t.status === 'closed') {
        if (!(num(t.exitPrice) > 0)) errors.exitPrice = 'Closed trades need an exit price greater than 0.';
        if (!t.closedAt) errors.closedAt = 'Closed trades need a close time.';
        else if (opened && timeMs(t.closedAt) < opened) errors.closedAt = 'Close time cannot be before open time.';
    }
    if (t.status !== 'closed' && t.closedAt && t.status !== 'cancelled') {
        // open/pending with a close time is inconsistent; cancelled may carry one
        errors.closedAt = 'Only closed or cancelled trades have a close time.';
    }
    const entry = num(t.entryPrice); const sl = num(t.stopLoss); const tp = num(t.takeProfit);
    if (entry > 0 && sl > 0) {
        if (sideOf(t.side) === 'LONG' && sl >= entry) errors.stopLoss = 'Stop loss must be below entry for a long.';
        if (sideOf(t.side) === 'SHORT' && sl <= entry) errors.stopLoss = 'Stop loss must be above entry for a short.';
    }
    if (entry > 0 && tp > 0) {
        if (sideOf(t.side) === 'LONG' && tp <= entry) errors.takeProfit = 'Take profit must be above entry for a long.';
        if (sideOf(t.side) === 'SHORT' && tp >= entry) errors.takeProfit = 'Take profit must be below entry for a short.';
    }
    return errors;
}
function autoEditViolations(existing, payload) {
    if (!existing || existing.source === 'manual') return [];
    const same = (a, b) => {
        if (a instanceof Date || b instanceof Date) return timeMs(a) === timeMs(b);
        if (typeof a === 'number' || typeof b === 'number') return Math.abs(num(a) - num(b)) <= 1e-9;
        return String(a ?? '') === String(b ?? '');
    };
    return Object.keys(payload || {}).filter((k) => SYNC_OWNED.includes(k) && !same(payload[k], existing[k]));
}

// ── Stats definitions (JRNL-17/18) ──────────────────────────────────────────
// total excludes cancelled (reported separately); open excludes pending
// (reported separately); winRate = wins/(wins+losses), breakevens excluded and
// reported; profitFactor null + profitFactorInfinite when wins and no losses.
function summarizeTrades(trades) {
    let total = 0; let open = 0; let pending = 0; let closed = 0; let cancelled = 0;
    let wins = 0; let losses = 0; let breakevens = 0;
    let netPnl = 0; let grossWin = 0; let grossLoss = 0; let funding = 0;
    let rSum = 0; let rCount = 0; let best = null; let worst = null;
    const bySetupMap = new Map();
    for (const t of trades || []) {
        if (t.status === 'cancelled') { cancelled += 1; continue; }
        total += 1;
        if (t.status === 'pending') { pending += 1; continue; }
        if (t.status !== 'closed') { open += 1; continue; }
        closed += 1;
        const pnl = num(t.pnl);
        netPnl += pnl; funding += num(t.funding);
        if (pnl > 0) { wins += 1; grossWin += pnl; } else if (pnl < 0) { losses += 1; grossLoss += Math.abs(pnl); } else breakevens += 1;
        const r = rMultipleFor(t);
        if (Number.isFinite(r)) { rSum += r; rCount += 1; }
        if (best == null || pnl > best) best = pnl; // iterative — no spread RangeError
        if (worst == null || pnl < worst) worst = pnl;
        const key = t.setup || 'Unlabelled';
        const s = bySetupMap.get(key) || { setup: key, trades: 0, wins: 0, pnl: 0 };
        s.trades += 1; if (pnl > 0) s.wins += 1; s.pnl += pnl;
        bySetupMap.set(key, s);
    }
    const decisive = wins + losses;
    return {
        total, open, pending, closed, cancelled, wins, losses, breakevens,
        winRate: decisive ? Math.round((wins / decisive) * 1000) / 10 : null,
        winRateDefinition: 'wins / (wins + losses), breakevens excluded',
        netPnl: round(netPnl, 2), funding: round(funding, 2),
        profitFactor: grossLoss > 0 ? Math.round((grossWin / grossLoss) * 100) / 100 : null,
        profitFactorInfinite: grossLoss === 0 && grossWin > 0,
        avgR: rCount ? Math.round((rSum / rCount) * 100) / 100 : null,
        bestTrade: best, worstTrade: worst,
        bySetup: [...bySetupMap.values()].map((s) => ({ ...s, pnl: round(s.pnl, 2) }))
            .sort((a, b) => b.trades - a.trades).slice(0, 8),
    };
}

// ── Pagination params (JRNL-11) ─────────────────────────────────────────────
function parsePagination(query = {}, { defaultLimit = 50, maxLimit = 500 } = {}) {
    const limit = Math.min(Math.max(parseInt(query.limit, 10) || defaultLimit, 1), maxLimit);
    let page = Math.max(parseInt(query.page, 10) || 1, 1);
    let offset = (page - 1) * limit;
    if (query.offset !== undefined) {
        offset = Math.max(parseInt(query.offset, 10) || 0, 0);
        page = Math.floor(offset / limit) + 1;
    }
    return { limit, page, offset };
}

// ── Screenshot identity / ownership / quota (JRNL-09/10/22) ────────────────
function selectExitShotTarget(candidates, { journalId, orderId, exitPrice, quantity, closedAt } = {}) {
    const list = candidates || [];
    if (journalId) {
        const hit = list.find((t) => String(t._id ?? t.id) === String(journalId));
        return hit ? { trade: hit } : { error: 'Journal entry not found.' };
    }
    if (orderId) {
        const hits = list.filter((t) => String(t.orderId || '') === String(orderId));
        if (hits.length === 1) return { trade: hits[0] };
        if (hits.length > 1) return { error: 'Ambiguous: multiple entries share that order id; pass journalId.' };
        return { error: 'No journal entry for that order id.' };
    }
    // Fallback must verify price/qty/time and refuse ambiguity.
    let pool = list.filter((t) => !(t.screenshots || []).some((s) => s.kind === 'exit'));
    if (num(exitPrice) > 0) pool = pool.filter((t) => num(t.exitPrice) > 0 && Math.abs(num(t.exitPrice) - num(exitPrice)) / num(exitPrice) <= 0.001);
    if (num(quantity) > 0) pool = pool.filter((t) => Math.abs(num(t.quantity) - num(quantity)) <= Math.max(1e-9, num(quantity) * 0.001));
    if (closedAt) pool = pool.filter((t) => t.closedAt && Math.abs(timeMs(t.closedAt) - timeMs(closedAt)) <= 30 * 60000);
    if (pool.length === 1) return { trade: pool[0] }; // single candidate: unambiguous
    if (pool.length > 1) return { error: 'Ambiguous screenshot target: pass journalId or orderId.' };
    return { error: 'No matching journal entry for exit screenshot; pass journalId or orderId.' };
}
function screenshotOwnedBy(shot, userId) {
    return Boolean(shot && shot.ownerId && String(shot.ownerId) === String(userId));
}
const MAX_SCREENSHOTS_PER_USER = 500;
const MAX_SCREENSHOT_BYTES_PER_USER = 250 * 1024 * 1024;
const MAX_SCREENSHOTS_PER_ENTRY = 12;
function quotaExceeded({ count = 0, bytes = 0, addBytes = 0 } = {}) {
    if (count + 1 > MAX_SCREENSHOTS_PER_USER) return `Screenshot limit reached (${MAX_SCREENSHOTS_PER_USER} per account). Delete old screenshots first.`;
    if (bytes + addBytes > MAX_SCREENSHOT_BYTES_PER_USER) return 'Screenshot storage quota reached. Delete old screenshots first.';
    return '';
}
// Strict data-URL validation: size estimated BEFORE decode, strict base64,
// full magic signatures (PNG 8 bytes, JPEG SOI+EOI, WebP RIFF+WEBP).
function decodeDataUrlImage(dataUrl, { maxBytes = 3 * 1024 * 1024 } = {}) {
    const raw = String(dataUrl || '');
    const m = raw.match(/^data:image\/(png|jpe?g|webp);base64,([A-Za-z0-9+/]+={0,2})$/);
    if (!m) return { error: 'Screenshot could not be read. Use a PNG, JPG or WebP image under 3 MB.' };
    const base64 = m[2];
    if (base64.length % 4 !== 0) return { error: 'Screenshot data is not valid base64.' };
    const estimated = (base64.length / 4) * 3;
    if (estimated > maxBytes + 3) return { error: 'Screenshot is larger than 3 MB.' };
    const buffer = Buffer.from(base64, 'base64');
    if (buffer.toString('base64') !== base64) return { error: 'Screenshot data is not valid base64.' };
    if (buffer.length < 64 || buffer.length > maxBytes) return { error: 'Screenshot could not be read. Use a PNG, JPG or WebP image under 3 MB.' };
    const isPng = buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const isJpg = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff
        && buffer[buffer.length - 2] === 0xff && buffer[buffer.length - 1] === 0xd9;
    const isWebp = buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP';
    const kind = isPng ? 'png' : isJpg ? 'jpg' : isWebp ? 'webp' : null;
    if (!kind) return { error: 'Screenshot could not be read. Use a PNG, JPG or WebP image under 3 MB.' };
    const declared = m[1] === 'jpeg' ? 'jpg' : m[1];
    if (declared !== kind) return { error: 'Screenshot type does not match its contents.' };
    return { buffer, ext: kind, bytes: buffer.length };
}

// ── Bot mirroring window / cursor (JRNL-12) ─────────────────────────────────
// Keyed on closed/updated time, not opened: a trade held 30 days closing today
// is in-window. Open trades are always in-window.
function botTradeInWindow(trade, sinceMs) {
    if (!trade) return false;
    if (trade.status === 'open') return true;
    const stamps = [trade.closedAt, trade.updatedAt, trade.filledAt].map(timeMs).filter(Boolean);
    return stamps.length ? Math.max(...stamps) >= sinceMs : timeMs(trade.openedAt || trade.createdAt) >= sinceMs;
}

// ── OANDA / demo aggregation (JRNL-20) ──────────────────────────────────────
function aggregateOandaFill(fillTx) {
    const closed = Array.isArray(fillTx?.tradesClosed) ? fillTx.tradesClosed : [];
    const opened = fillTx?.tradeOpened || null;
    return {
        tradeIds: [...closed.map((c) => String(c.tradeID)), ...(opened ? [String(opened.tradeID)] : [])].filter(Boolean),
        closedUnits: closed.reduce((s, c) => s + Math.abs(num(c.units)), 0),
        realizedPL: closed.reduce((s, c) => s + num(c.realizedPL), 0),
        financing: closed.reduce((s, c) => s + num(c.financing), 0),
        commission: Math.abs(num(fillTx?.commission)),
        price: num(fillTx?.price),
        time: fillTx?.time ? new Date(fillTx.time) : null,
    };
}
function aggregateDemoCloses(closedTrades, remainingPosition) {
    const rows = [...(closedTrades || [])].sort((a, b) => timeMs(a.closedAt) - timeMs(b.closedAt));
    const qty = rows.reduce((s, r) => s + num(r.qty), 0);
    return {
        qty,
        pnl: round(rows.reduce((s, r) => s + num(r.pnl), 0)),
        fees: round(rows.reduce((s, r) => s + Math.abs(num(r.fee ?? r.fees)), 0)),
        exitPrice: qty > EPS ? rows.reduce((s, r) => s + num(r.exitPrice) * num(r.qty), 0) / qty : 0,
        closedAt: rows.length ? rows[rows.length - 1].closedAt : null,
        closeReason: rows.length ? normalizeCloseReason(rows[rows.length - 1].closeReason) : '',
        partial: Boolean(remainingPosition && num(remainingPosition.qty) > EPS),
        remainingQty: remainingPosition ? num(remainingPosition.qty) : 0,
        events: rows.map((r) => ({
            qty: num(r.qty), exitPrice: num(r.exitPrice), pnl: num(r.pnl),
            fees: Math.abs(num(r.fee ?? r.fees)), closedAt: r.closedAt,
            orderId: String(r.orderId || ''), fillId: String(r._id ?? r.id ?? ''),
        })),
    };
}

// Dedupe identity (JRNL-08): scoped by source/exchange/market/venue.
function orderIdentityKey({ userId, source, exchange, market, venue, orderId } = {}) {
    return [userId, source || 'terminal', exchange || '', market || '', venue || '', orderId || ''].join('|');
}

module.exports = {
    EPS, num, round, timeMs, sideOf,
    CLOSE_REASONS, normalizeCloseReason, classifyClose,
    allocateClosingFills, allocateBybitClosed, allocatePosition,
    paginate, canFinaliseClose, selectUnclaimedIncome, allocateFunding,
    partialCloseEvents, dailyPnlFromPartials,
    contractSizeFor, quoteToAccountRate, forexPnl, initialRisk, rMultipleFor,
    USER_EDITABLE_AUTO, SYNC_OWNED, validateJournalTrade, autoEditViolations,
    summarizeTrades, parsePagination,
    selectExitShotTarget, screenshotOwnedBy, quotaExceeded, decodeDataUrlImage,
    MAX_SCREENSHOTS_PER_USER, MAX_SCREENSHOT_BYTES_PER_USER, MAX_SCREENSHOTS_PER_ENTRY,
    botTradeInWindow, aggregateOandaFill, aggregateDemoCloses, orderIdentityKey,
};
