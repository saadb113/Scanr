'use strict';

// Screener API — shared cached market data + indicators for Scanner > Screener,
// plus server-synced saved scanners. Auth-protected (mounted after
// requireActiveAuth in server.js).

const express = require('express');
const zlib = require('zlib');
const { getMarketPayload, getMetricsPayload, requestOnDemand } = require('./utils/screenerService');
const { SavedScanner } = require('./models');

const router = express.Router();

// ── Per-user rate limiting ────────────────────────────────────────────────
// Screener reads are shared-cache hits, but one client spamming refresh
// must not hammer the backend (or trigger on-demand upstream builds).
// Fixed window per user; generous for normal polling (market 5s + metrics
// fast-poll ≈ 45/min peak), tight enough to stop abuse.
const RATE_WINDOW_MS = 60 * 1000;
const RATE_LIMITS = { read: 180, write: 60 };
const rateBuckets = new Map(); // key -> { count, resetAt }
function rateLimit(kind) {
  return (req, res, next) => {
    const who = String(req.appUserId || req.session?.userId || req.ip || 'anon');
    const key = `${kind}:${who}`;
    const now = Date.now();
    let bucket = rateBuckets.get(key);
    if (!bucket || now >= bucket.resetAt) {
      bucket = { count: 0, resetAt: now + RATE_WINDOW_MS };
      rateBuckets.set(key, bucket);
      if (rateBuckets.size > 5000) {
        for (const [k, v] of rateBuckets) if (now >= v.resetAt) rateBuckets.delete(k);
      }
    }
    bucket.count += 1;
    if (bucket.count > RATE_LIMITS[kind]) {
      const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfter));
      return res.status(429).json({ ok: false, error: 'Too many screener requests — slow down and retry shortly.' });
    }
    return next();
  };
}

function sendJson(req, res, payload) {
  const body = JSON.stringify(payload);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Vary', 'Accept-Encoding');
  const acceptsGzip = /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''));
  if (acceptsGzip && body.length > 1024) {
    zlib.gzip(body, (err, buf) => {
      if (err) { res.end(body); return; }
      res.setHeader('Content-Encoding', 'gzip');
      res.end(buf);
    });
    return;
  }
  res.end(body);
}

function statusForError(err) {
  const msg = String(err?.message || '');
  return /Unsupported exchange|Unsupported quote/.test(msg) ? 400 : 502;
}

router.get('/market', rateLimit('read'), async (req, res) => {
  try {
    const payload = await getMarketPayload(req.query || {});
    sendJson(req, res, payload);
  } catch (e) {
    res.status(statusForError(e)).json({ ok: false, error: e?.message || 'Screener market data is unavailable right now.' });
  }
});

router.get('/metrics', rateLimit('read'), (req, res) => {
  try {
    // On-demand: symbols the client is actually showing/filtering but that
    // sit outside the top-200 universe get computed (capped, deduped) and
    // merged into the shared cache for the next poll.
    if (req.query?.symbols) {
      requestOnDemand(req.query || {}, req.query?.tf, String(req.query.symbols).split(','));
    }
    const payload = getMetricsPayload(req.query || {}, req.query?.tf, req.query?.tfs);
    sendJson(req, res, payload);
  } catch (e) {
    res.status(statusForError(e)).json({ ok: false, error: e?.message || 'Screener indicators are unavailable right now.' });
  }
});

// ── Saved scanners (server-synced) ────────────────────────────────────────
const MAX_SAVED_SCANNERS = 20;
const CONFIG_KEYS = ['exchange', 'quote', 'sector', 'mcapRange', 'volRange', 'candleSize', 'columnSet', 'rules', 'activePreset'];
function sanitizeScanner(input) {
  const name = String(input?.name || '').trim().slice(0, 80);
  if (!name) return null;
  const raw = (input && typeof input.config === 'object' && input.config) || input || {};
  const config = {};
  for (const key of CONFIG_KEYS) {
    if (raw[key] === undefined) continue;
    if (key === 'rules') {
      config.rules = (Array.isArray(raw.rules) ? raw.rules : []).slice(0, 20).map((r) => ({
        field: String(r?.field || '').slice(0, 40),
        op: ['<', '>', '<=', '>='].includes(r?.op) ? r.op : '<',
        value: Number(r?.value),
        tf: String(r?.tf || '4h').slice(0, 8),
      })).filter((r) => r.field && Number.isFinite(r.value));
    } else if (raw[key] === null || typeof raw[key] === 'string') {
      config[key] = raw[key] === null ? null : String(raw[key]).slice(0, 60);
    }
  }
  return { name, config };
}
const scannerView = (doc) => ({ name: doc.name, ...(doc.config || {}) });

router.get('/scanners', rateLimit('read'), async (req, res) => {
  try {
    const docs = await SavedScanner.find({ userId: req.appUserId }).sort({ updatedAt: 1 }).lean();
    res.json({ ok: true, scanners: docs.map(scannerView) });
  } catch (e) {
    res.status(500).json({ ok: false, error: 'Could not load saved scanners.' });
  }
});

router.post('/scanners', rateLimit('write'), async (req, res) => {
  try {
    const clean = sanitizeScanner(req.body || {});
    if (!clean) return res.status(400).json({ ok: false, error: 'Scanner name is required.' });
    const existing = await SavedScanner.findOne({ userId: req.appUserId, name: clean.name }).lean();
    if (!existing) {
      const count = await SavedScanner.countDocuments({ userId: req.appUserId });
      if (count >= MAX_SAVED_SCANNERS) {
        return res.status(400).json({ ok: false, error: `You can save up to ${MAX_SAVED_SCANNERS} scanners — delete one first.` });
      }
    }
    await SavedScanner.findOneAndUpdate(
      { userId: req.appUserId, name: clean.name },
      { $set: { config: clean.config } },
      { upsert: true, new: true },
    );
    const docs = await SavedScanner.find({ userId: req.appUserId }).sort({ updatedAt: 1 }).lean();
    return res.json({ ok: true, scanners: docs.map(scannerView) });
  } catch (e) {
    return res.status(500).json({ ok: false, error: 'Could not save scanner.' });
  }
});

router.delete('/scanners', rateLimit('write'), async (req, res) => {
  try {
    const name = String(req.body?.name || req.query?.name || '').trim();
    if (!name) return res.status(400).json({ ok: false, error: 'Scanner name is required.' });
    await SavedScanner.deleteOne({ userId: req.appUserId, name });
    const docs = await SavedScanner.find({ userId: req.appUserId }).sort({ updatedAt: 1 }).lean();
    return res.json({ ok: true, scanners: docs.map(scannerView) });
  } catch (e) {
    return res.status(500).json({ ok: false, error: 'Could not delete scanner.' });
  }
});

router._test = { rateLimit, sanitizeScanner, RATE_LIMITS, rateBuckets };
module.exports = router;
