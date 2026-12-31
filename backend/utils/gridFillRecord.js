'use strict';

// GRID-08: idempotent GridFill recording. A fill is keyed by
// {gridBotId, orderId} (unique partial index in models.js). Recording the
// same exchange order twice returns the existing record with created:false
// so callers only advance aggregates (profit/fees/cycles) on the first
// insert. Errors are never swallowed: a failed insert throws and the poll
// cycle fails/retries instead of advancing aggregates without a record.
async function recordGridFill(GridFill, doc) {
    const orderId = doc && doc.orderId ? String(doc.orderId) : null;
    if (orderId && typeof GridFill.findOne === 'function') {
        const existing = await GridFill.findOne({ gridBotId: String(doc.gridBotId), orderId });
        const found = existing && typeof existing.lean === 'function' ? await existing.lean() : existing;
        if (found) return { created: false, fill: found };
    }
    try {
        const fill = await GridFill.create({ ...doc, orderId });
        return { created: true, fill };
    } catch (error) {
        // Concurrent insert won the unique index: treat as already recorded.
        if (orderId && (error.code === 11000 || /duplicate key/i.test(String(error.message || '')))) {
            const existing = await GridFill.findOne({ gridBotId: String(doc.gridBotId), orderId });
            const found = existing && typeof existing.lean === 'function' ? await existing.lean() : existing;
            if (found) return { created: false, fill: found };
        }
        throw error;
    }
}

module.exports = { recordGridFill };
