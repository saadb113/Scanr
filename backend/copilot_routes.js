'use strict';

const express = require('express');
const mongoose = require('mongoose');
const { CopilotChat } = require('./models');

const router = express.Router();

// AI-12: chat storage must not accept arbitrary proposal objects verbatim.
// Proposals are allowlisted to the normalized shape, size-capped, and the
// strategy save path re-validates blocks server-side regardless.
const PROPOSAL_KEYS = ['kind', 'name', 'pairs', 'pair', 'isForex', 'market', 'timeframe',
    'summary', 'entry', 'exit', 'risk', 'protection', 'canvas', 'description', 'steps', 'warnings'];
function cleanProposal(proposal) {
    if (!proposal || typeof proposal !== 'object' || Array.isArray(proposal)) return null;
    let bytes = 0;
    try { bytes = Buffer.byteLength(JSON.stringify(proposal), 'utf8'); } catch (_) { return null; }
    if (bytes > 200000) return null;
    const out = {};
    for (const key of PROPOSAL_KEYS) {
        if (proposal[key] !== undefined) out[key] = proposal[key];
    }
    if (out.kind !== undefined && out.kind !== 'strategy' && out.kind !== 'indicator') return null;
    if (typeof out.name !== 'string' || !out.name.trim()) return null;
    return out;
}
function cleanBuilt(built) {
    if (!built || typeof built !== 'object' || Array.isArray(built)) return null;
    const out = {};
    for (const key of ['strategyId', 'indicatorId', 'name', 'kind', 'edited']) {
        if (built[key] !== undefined) out[key] = typeof built[key] === 'string' ? built[key].slice(0, 120) : built[key];
    }
    return out;
}

function cleanMessages(list) {
    if (!Array.isArray(list)) return [];
    return list.slice(-200).map((m, i) => {
        if (!m || typeof m !== 'object') return null;
        const role = m.role === 'user' ? 'user' : 'assistant';
        const out = {
            id: String(m.id || `m_${Date.now()}_${i}`).slice(0, 80),
            role,
            text: String(m.text || '').slice(0, 20000),
            suggestions: Array.isArray(m.suggestions) ? m.suggestions.slice(0, 6).map((s) => String(s).slice(0, 300)) : [],
            proposal: cleanProposal(m.proposal),
            built: cleanBuilt(m.built),
            error: m.error ? String(m.error).slice(0, 500) : null,
            retry: typeof m.retry === 'string' ? m.retry.slice(0, 4000) : null,
            editTargetId: m.editTargetId ? String(m.editTargetId).slice(0, 80) : null,
            editTargetKind: m.editTargetKind === 'indicator' || m.editTargetKind === 'strategy' ? m.editTargetKind : null,
            // AI-15: target version the proposal was drafted against.
            editTargetVersion: m.editTargetVersion ? String(m.editTargetVersion).slice(0, 40) : null,
            proposalCreatedAt: Number.isFinite(Number(m.proposalCreatedAt)) && Number(m.proposalCreatedAt) > 0 ? Number(m.proposalCreatedAt) : null,
        };
        return out;
    }).filter(Boolean);
}

function cleanTitle(value, messages) {
    let title = String(value || '').trim().slice(0, 120);
    if (!title) {
        const firstUser = (Array.isArray(messages) ? messages : []).find((m) => m && m.role === 'user' && m.text);
        title = firstUser ? String(firstUser.text).replace(/\s+/g, ' ').trim().slice(0, 70) : 'New conversation';
    }
    return title || 'New conversation';
}

function payloadTooBig(messages) {
    try { return Buffer.byteLength(JSON.stringify(messages || []), 'utf8') > 1500000; }
    catch (_) { return true; }
}

// GET /api/copilot/chats — recent conversations (summaries only)
router.get('/chats', async (req, res) => {
    try {
        // Pinned conversations stay on top (most recently pinned first); the
        // rest are newest-first by last update.
        const docs = await CopilotChat.find({ userId: req.session.userId })
            .sort({ pinned: -1, pinnedAt: -1, updatedAt: -1 }).limit(60).lean();
        const chats = docs.map((d) => {
            const msgs = Array.isArray(d.messages) ? d.messages : [];
            const firstUser = msgs.find((m) => m && m.role === 'user' && m.text);
            const last = [...msgs].reverse().find((m) => m && m.text);
            return {
                _id: String(d._id),
                title: d.title || 'New conversation',
                preview: last ? String(last.text).replace(/\s+/g, ' ').trim().slice(0, 120) : '',
                createdAt: d.createdAt,
                updatedAt: d.updatedAt,
                pinned: Boolean(d.pinned),
                pinnedAt: d.pinnedAt || null,
                messageCount: msgs.length,
                firstQuestion: firstUser ? String(firstUser.text).slice(0, 140) : '',
            };
        });
        res.json({ ok: true, chats });
    } catch (e) {
        console.error('[copilot chats list]', e.message);
        res.status(500).json({ ok: false, error: 'Could not load conversations.' });
    }
});

// GET /api/copilot/chats/:id — full conversation
router.get('/chats/:id', async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ ok: false, error: 'Conversation not found.' });
        const doc = await CopilotChat.findOne({ _id: req.params.id, userId: req.session.userId }).lean();
        if (!doc) return res.status(404).json({ ok: false, error: 'Conversation not found.' });
        res.json({
            ok: true,
            chat: {
                _id: String(doc._id),
                title: doc.title,
                messages: Array.isArray(doc.messages) ? doc.messages : [],
                editingStrategyId: doc.editingStrategyId || '',
                editingIndicatorId: doc.editingIndicatorId || '',
                pinned: Boolean(doc.pinned),
                createdAt: doc.createdAt,
                updatedAt: doc.updatedAt,
            },
        });
    } catch (e) {
        res.status(500).json({ ok: false, error: 'Could not load conversation.' });
    }
});

// POST /api/copilot/chats — create a conversation
router.post('/chats', async (req, res) => {
    try {
        const body = (req.body && typeof req.body === 'object') ? req.body : {};
        const messages = cleanMessages(body.messages);
        if (payloadTooBig(messages)) return res.status(413).json({ ok: false, error: 'Conversation is too large to save.' });
        const doc = await CopilotChat.create({
            userId: req.session.userId,
            title: cleanTitle(body.title, messages),
            messages,
            editingStrategyId: String(body.editingStrategyId || '').slice(0, 80),
            editingIndicatorId: String(body.editingIndicatorId || '').slice(0, 80),
        });
        res.json({ ok: true, chat: { _id: String(doc._id), title: doc.title, updatedAt: doc.updatedAt } });
    } catch (e) {
        res.status(500).json({ ok: false, error: 'Could not save conversation.' });
    }
});

// PUT /api/copilot/chats/:id — update title/messages/editing context
router.put('/chats/:id', async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ ok: false, error: 'Conversation not found.' });
        const doc = await CopilotChat.findOne({ _id: req.params.id, userId: req.session.userId });
        if (!doc) return res.status(404).json({ ok: false, error: 'Conversation not found.' });
        const body = (req.body && typeof req.body === 'object') ? req.body : {};
        if (body.messages !== undefined) {
            const messages = cleanMessages(body.messages);
            if (payloadTooBig(messages)) return res.status(413).json({ ok: false, error: 'Conversation is too large to save.' });
            doc.messages = messages;
            if (!body.title) doc.title = cleanTitle('', messages);
        }
        if (body.title !== undefined) doc.title = cleanTitle(body.title, doc.messages);
        if (body.editingStrategyId !== undefined) doc.editingStrategyId = String(body.editingStrategyId || '').slice(0, 80);
        if (body.editingIndicatorId !== undefined) doc.editingIndicatorId = String(body.editingIndicatorId || '').slice(0, 80);
        if (body.pinned !== undefined) {
            const nextPinned = body.pinned === true;
            if (nextPinned !== Boolean(doc.pinned)) doc.pinnedAt = nextPinned ? new Date() : null;
            doc.pinned = nextPinned;
        }
        // A rename / pin toggle should not reshuffle "recently updated" order.
        const touchOnlyPinnedOrTitle = body.messages === undefined && body.editingStrategyId === undefined && body.editingIndicatorId === undefined;
        await doc.save({ timestamps: !touchOnlyPinnedOrTitle });
        res.json({ ok: true, chat: { _id: String(doc._id), title: doc.title, pinned: Boolean(doc.pinned), updatedAt: doc.updatedAt } });
    } catch (e) {
        res.status(500).json({ ok: false, error: 'Could not save conversation.' });
    }
});

// DELETE /api/copilot/chats/:id
router.delete('/chats/:id', async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ ok: false, error: 'Conversation not found.' });
        const r = await CopilotChat.deleteOne({ _id: req.params.id, userId: req.session.userId });
        if (!r.deletedCount) return res.status(404).json({ ok: false, error: 'Conversation not found.' });
        res.json({ ok: true });
    } catch (e) {
        res.status(500).json({ ok: false, error: 'Could not delete conversation.' });
    }
});

module.exports = router;
module.exports._internal = { cleanMessages, cleanProposal, cleanBuilt };
