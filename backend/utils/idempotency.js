'use strict';

// TERM-07: order-submission idempotency. One UUID per user intent (generated
// by the frontend, retained across timeouts/retries) is claimed in a
// unique-indexed record BEFORE the venue call. A repeat submission with the
// same key returns the original result instead of placing a second order; a
// repeat while the outcome is still unknown is rejected as unknown-outcome
// (never silently re-placed). The same key is also passed to the venue as
// the client order id where supported, so reconciliation can find the fill.

const crypto = require('crypto');

const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$/;

function normalizeKey(raw) {
    if (raw == null || raw === '') return null;
    const key = String(raw).trim();
    if (!KEY_RE.test(key)) {
        throw new Error('idempotencyKey must be 8-128 characters of letters, digits, "-" or "_".');
    }
    return key;
}

function fingerprint(payload) {
    const canonical = {};
    for (const k of Object.keys(payload || {}).sort()) {
        const v = payload[k];
        if (v === undefined || v === null || v === '') continue;
        canonical[k] = typeof v === 'number' ? Number(v) : String(v);
    }
    return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

function defaultModel() {
    return require('../models').IdempotencyKey;
}

// Returns { claimed:true, record } for the first submission, or
// { claimed:false, record } for a duplicate. Throws on key reuse with a
// different payload (the frontend must mint a new key when the order changes).
async function claim({ userId, key, scope, payload, model = null }) {
    const Model = model || defaultModel();
    const fp = fingerprint(payload);
    try {
        const record = await Model.create({
            userId: String(userId), key, scope, fingerprint: fp, status: 'pending',
            expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        });
        return { claimed: true, record };
    } catch (error) {
        if (error?.code !== 11000) throw error;
        const record = await Model.findOne({ userId: String(userId), key, scope }).lean();
        if (!record) throw error;
        if (record.fingerprint !== fp) {
            const conflict = new Error('This idempotency key was already used for a different order. Refresh the form and try again.');
            conflict.statusCode = 409;
            throw conflict;
        }
        return { claimed: false, record };
    }
}

async function complete({ record, result, model = null }) {
    if (!record?._id) return;
    const Model = model || defaultModel();
    await Model.updateOne({ _id: record._id }, { $set: { status: 'completed', result } });
}

async function fail({ record, error, unknown = false, model = null }) {
    if (!record?._id) return;
    const Model = model || defaultModel();
    await Model.updateOne(
        { _id: record._id },
        { $set: { status: unknown ? 'unknown' : 'failed', error: String(error?.message || error || '') } },
    );
}

// What a duplicate submission should receive. Completed -> original result
// flagged duplicate. Failed (definitive venue rejection) -> same rejection.
// Pending/unknown -> 409 unknown-outcome; the caller must reconcile/check
// positions, never place a fresh order under a new key blindly.
function duplicateOutcome(record) {
    if (record.status === 'completed') return { kind: 'result', result: { ...(record.result || {}), duplicate: true } };
    if (record.status === 'failed') return { kind: 'error', statusCode: 400, message: record.error || 'The original order was rejected.' };
    return {
        kind: 'error',
        statusCode: 409,
        message: 'This order was already submitted and its outcome is not confirmed yet. Check your positions/orders before retrying — do not place it again.',
        unknownOutcome: true,
    };
}

module.exports = { normalizeKey, fingerprint, claim, complete, fail, duplicateOutcome };
