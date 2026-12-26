'use strict';

const express = require('express');
const chat = require('./chat');

const OBJECT_ID_RE = /^[a-f\d]{24}$/i;

function createRouter(io) {
    const router = express.Router();

    function viewerOf(req) {
        const u = req.appUser || {};
        return { id: String(req.appUserId || u._id || ''), isAdmin: u.role === 'admin', user: u };
    }

    // Light spam guard: 20 messages per 30 s per user.
    const hits = new Map();
    function allowMessage(uid) {
        const now = Date.now();
        const list = (hits.get(uid) || []).filter((t) => now - t < 30000);
        if (list.length >= 20) { hits.set(uid, list); return false; }
        list.push(now);
        hits.set(uid, list);
        if (hits.size > 5000) { for (const [k, v] of hits) if (!v.some((t) => now - t < 30000)) hits.delete(k); }
        return true;
    }
    // Upload guard: 30 images per minute per user.
    const uploadHits = new Map();
    function allowUpload(uid) {
        const now = Date.now();
        const list = (uploadHits.get(uid) || []).filter((t) => now - t < 60000);
        if (list.length >= 30) { uploadHits.set(uid, list); return false; }
        list.push(now);
        uploadHits.set(uid, list);
        if (uploadHits.size > 5000) { for (const [k, v] of uploadHits) if (!v.some((t) => now - t < 60000)) uploadHits.delete(k); }
        return true;
    }

    function roomsFor(message) {
        if (message.channel === 'support' && message.supportUserId) return [String(message.supportUserId), 'admins'];
        return ['chat-public'];
    }
    function emitChat(event, payload, message) {
        if (!io) return;
        try {
            let target = io;
            for (const room of roomsFor(message)) target = target.to(room);
            target.emit(event, payload);
        } catch (_) { /* realtime is best-effort; clients also poll */ }
    }

    // Sidebar + header metadata: channels with unread counts, support inbox (admin).
    router.get('/channels', async (req, res) => {
        try {
            const viewer = viewerOf(req);
            res.json(await chat.listChannelsMeta(viewer));
        } catch (e) { res.status(500).json({ error: e.message }); }
    });

    // Preview for the "Share P&L" card (computed from the caller's journal).
    router.get('/pnl', async (req, res) => {
        try {
            const viewer = viewerOf(req);
            const pnl = await chat.computePnlShare(viewer.id, String(req.query.period || '30d'));
            res.json({ ok: true, pnl });
        } catch (e) { res.status(500).json({ error: e.message }); }
    });

    // Messages of a public channel, or of a support conversation.
    router.get('/messages', async (req, res) => {
        try {
            const viewer = viewerOf(req);
            const channel = String(req.query.channel || '');
            if (channel === 'support') {
                let threadUser = viewer.id;
                if (viewer.isAdmin) {
                    const target = String(req.query.userId || '');
                    if (!OBJECT_ID_RE.test(target)) return res.status(400).json({ error: 'Choose a support conversation.' });
                    threadUser = target;
                }
                const out = await chat.listMessages({
                    viewer, channel: 'support', supportUserId: threadUser,
                    before: req.query.before, limit: req.query.limit, q: req.query.q,
                });
                if (!out.ok) return res.status(out.status || 400).json({ error: out.error });
                if (!req.query.q) await chat.markRead(viewer.id, viewer.isAdmin ? `support:${threadUser}` : 'support');
                return res.json({ ...out, supportUserId: threadUser, channel: { ...chat.SUPPORT, threadUserId: threadUser } });
            }
            const ch = chat.channelById(channel);
            if (!ch) return res.status(404).json({ error: 'Channel not found.' });
            const out = await chat.listMessages({
                viewer, channel, before: req.query.before, limit: req.query.limit, q: req.query.q,
            });
            if (!out.ok) return res.status(out.status || 400).json({ error: out.error });
            if (!req.query.q) await chat.markRead(viewer.id, channel);
            const canPost = chat.canPostInChannel(ch, viewer.isAdmin);
            res.json({
                ...out,
                channel: {
                    id: ch.id, name: ch.name, group: ch.group, icon: ch.icon, desc: ch.desc,
                    readOnly: !canPost, readOnlyNote: !canPost ? (ch.readOnlyNote || 'Only admins can post here.') : '',
                },
            });
        } catch (e) { res.status(500).json({ error: e.message }); }
    });

    // Upload one image from either composer (compressed data URL -> private file).
    router.post('/uploads', async (req, res) => {
        try {
            const viewer = viewerOf(req);
            if (!allowUpload(viewer.id)) return res.status(429).json({ error: 'Too many uploads — wait a moment and try again.' });
            const out = chat.saveChatImage({
                dataUrl: req.body?.dataUrl,
                ownerId: viewer.id,
                name: req.body?.name,
                width: req.body?.width,
                height: req.body?.height,
            });
            if (!out.ok) return res.status(out.status || 400).json({ error: out.error });
            res.json({ ok: true, image: out.image });
        } catch (e) { res.status(500).json({ error: e.message }); }
    });

    // Serve an attached chat image only to people who can read its message.
    router.get('/media/:id', async (req, res) => {
        try {
            const viewer = viewerOf(req);
            const out = await chat.getChatMediaMeta({ viewer, id: String(req.params.id || '') });
            if (!out) return res.status(404).json({ error: 'Image not found.' });
            if (out.forbidden) return res.status(403).json({ error: 'You cannot access this image.' });
            res.set('Cache-Control', 'private, max-age=3600');
            res.type(out.mime);
            res.sendFile(out.filePath);
        } catch (e) { res.status(500).json({ error: e.message }); }
    });

    // One root message with its thread of replies.
    router.get('/messages/:id/thread', async (req, res) => {
        try {
            const viewer = viewerOf(req);
            const out = await chat.getThread({ viewer, messageId: String(req.params.id || '') });
            if (!out.ok) return res.status(out.status || 400).json({ error: out.error });
            res.json(out);
        } catch (e) { res.status(500).json({ error: e.message }); }
    });

    // Post a message (text + optional uploaded images, or kind:'pnl' to share a
    // P&L card built server-side). parentId makes it a thread reply.
    router.post('/messages', async (req, res) => {
        try {
            const viewer = viewerOf(req);
            if (!allowMessage(viewer.id)) return res.status(429).json({ error: "You're sending messages too quickly — slow down a little." });
            const { channel, body, kind, period, trade, userId, parentId, imageIds } = req.body || {};
            if (kind === 'pnl' && parentId) return res.status(400).json({ error: 'Share your P&L from the main channel, not inside a thread.' });
            const messageKind = kind === 'pnl' ? 'pnl' : kind === 'trade' ? 'trade' : 'text';
            let supportUserId = null;
            if (!parentId && channel === 'support') {
                if (viewer.isAdmin) {
                    if (!OBJECT_ID_RE.test(String(userId || ''))) return res.status(400).json({ error: 'Choose a support conversation.' });
                    supportUserId = String(userId);
                } else {
                    supportUserId = viewer.id;
                }
            }
            const out = await chat.createMessage({
                user: viewer.user,
                channel: String(channel || ''),
                supportUserId,
                body,
                kind: messageKind,
                period,
                trade,
                parentId: parentId ? String(parentId) : null,
                imageIds: messageKind === 'text' ? imageIds : [],
            });
            if (!out.ok) return res.status(out.status || 400).json({ error: out.error });
            const m = out.message;
            emitChat('chat:message', { id: m.id, channel: m.channel, supportUserId: m.supportUserId, parentId: m.parentId || null }, m);
            res.json({ ok: true, message: m });
        } catch (e) { res.status(500).json({ error: e.message }); }
    });

    // Toggle a reaction on a message.
    router.post('/messages/:id/reactions', async (req, res) => {
        try {
            const viewer = viewerOf(req);
            const out = await chat.toggleReaction({ viewer, messageId: String(req.params.id || ''), key: String(req.body?.key || '') });
            if (!out.ok) return res.status(out.status || 400).json({ error: out.error });
            emitChat('chat:reaction', { id: out.message.id, channel: out.message.channel, supportUserId: out.message.supportUserId, parentId: out.message.parentId || null }, out.message);
            res.json({ ok: true, message: out.message });
        } catch (e) { res.status(500).json({ error: e.message }); }
    });

    // Delete a message: the author, or any admin (in any channel / support thread).
    router.delete('/messages/:id', async (req, res) => {
        try {
            const viewer = viewerOf(req);
            const out = await chat.deleteMessage({ viewer, messageId: String(req.params.id || '') });
            if (!out.ok) return res.status(out.status || 400).json({ error: out.error });
            emitChat('chat:message_deleted', { id: out.message.id, channel: out.message.channel, supportUserId: out.message.supportUserId, parentId: out.message.parentId || null }, out.message);
            res.json({ ok: true, message: out.message });
        } catch (e) { res.status(500).json({ error: e.message }); }
    });

    return router;
}

module.exports = { createRouter };
