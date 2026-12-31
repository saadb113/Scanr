'use strict';

// DASH-15: server-side close-all orchestration.
//
// The dashboard used to loop close-by-symbol over a stale client snapshot:
// duplicate-symbol hedge legs could be double-closed or error, partial fills
// were counted as closed, and the final message did not match venue state.
// This orchestrator works on a FRESH server-side position list, closes each
// position identity exactly once (sequentially, so venue state stays
// coherent), and reports an exact per-position result:
//   closed  — executedQty covers the full current quantity
//   partial — some quantity executed, remainder still open
//   failed  — close threw, or nothing executed
// A retry after a timeout is safe: the caller re-fetches fresh positions, so
// already-closed legs are simply absent.

function positionIdentity(p) {
    if (!p) return '';
    // Demo rows carry a stable row id; venue legs are symbol+side(+positionSide).
    if (p.id != null && String(p.id) !== '') return `id:${p.id}`;
    const symbol = String(p.symbol || '').toUpperCase();
    const side = String(p.side || '').toLowerCase();
    const leg = String(p.positionSide || '').toUpperCase();
    return `${symbol}|${side}|${leg}`;
}

function positionQty(p) {
    const q = Math.abs(Number(p?.size ?? p?.qty ?? p?.units ?? p?.amount));
    return Number.isFinite(q) ? q : 0;
}

// positions: fresh list from the venue. closeOne(position) must close the
// full current quantity of exactly that leg and resolve
// { executedQty, price?, pnl? } (executedQty may be undefined when the venue
// confirms a full close without reporting quantity — treated as full).
async function closeAllPositions(positions, closeOne) {
    const list = Array.isArray(positions) ? positions : [];
    const seen = new Set();
    const results = [];
    for (const position of list) {
        const id = positionIdentity(position);
        const qty = positionQty(position);
        const base = {
            id: position?.id ?? id,
            symbol: position?.symbol || '',
            side: position?.side || '',
            requestedQty: qty,
        };
        if (!id || seen.has(id)) {
            // Same identity twice in the snapshot: never attempt a second
            // close for a leg that was already handled.
            results.push({ ...base, executedQty: 0, status: 'skipped', error: 'Duplicate position identity in snapshot — not closed twice.' });
            continue;
        }
        seen.add(id);
        if (!(qty > 0)) {
            results.push({ ...base, executedQty: 0, status: 'failed', error: 'Position quantity is not positive.' });
            continue;
        }
        try {
            const r = await closeOne(position);
            const executedRaw = r?.executedQty ?? r?.qty ?? r?.units;
            const executed = executedRaw == null ? qty : Math.abs(Number(executedRaw));
            if (!Number.isFinite(executed) || executed <= 0) {
                results.push({ ...base, executedQty: 0, status: 'failed', error: 'Close executed no quantity.' });
            } else if (executed + 1e-12 >= qty) {
                results.push({ ...base, executedQty: executed, status: 'closed', price: r?.price || 0, pnl: r?.pnl ?? null });
            } else {
                results.push({ ...base, executedQty: executed, status: 'partial', price: r?.price || 0, pnl: r?.pnl ?? null, error: `Only ${executed} of ${qty} executed — remainder still open.` });
            }
        } catch (e) {
            results.push({ ...base, executedQty: 0, status: 'failed', error: String(e?.message || e) });
        }
    }
    const closed = results.filter((r) => r.status === 'closed').length;
    const partial = results.filter((r) => r.status === 'partial').length;
    const failed = results.filter((r) => r.status === 'failed').length;
    const skipped = results.filter((r) => r.status === 'skipped').length;
    return { results, closed, partial, failed, skipped, total: results.length };
}

module.exports = { closeAllPositions, positionIdentity, positionQty };
